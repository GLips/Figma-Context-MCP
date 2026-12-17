/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The SSRF-guarded fetch behind every http(s) source an agent names for flcm media. The model picks the
// url through the untrusted plugin, so the guard assumes a hostile one: only public unicast hosts are
// dialed, every redirect hop is re-guarded, and the body is read under the caller's byte cap.
import { lookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { Agent, fetch } from "undici";
import ipaddr from "ipaddr.js";
import { readBodyWithLimit } from "~/utils/read-body.js";

// Redirects are followed manually so every hop gets the literal-IP check and a fresh validated dial.
// Bounded so a redirect loop can't spin forever.
const MAX_REDIRECTS = 3;

// True for any address the sandbox has no business reaching through us: loopback, private (RFC1918), CGNAT,
// link-local, unique-local, multicast, reserved, unspecified — everything that isn't a public unicast host.
// An allowlist (block all but "unicast") is the safe default: a new reserved range is blocked by omission,
// never allowed by an out-of-date blocklist. IPv4-mapped IPv6 (::ffff:10.0.0.1) is unwrapped so it can't
// smuggle a private v4 past the v6 check.
export function isBlockedAddress(ip: string): boolean {
  const addr = ipaddr.parse(ip);
  if (addr instanceof ipaddr.IPv6 && addr.isIPv4MappedAddress()) {
    return addr.toIPv4Address().range() !== "unicast";
  }
  return addr.range() !== "unicast";
}

function blockedAddressError(host: string, address: string): Error {
  return new Error(
    `host "${host}" resolves to a blocked (private/loopback/link-local) address ${address}`,
  );
}

// The socket's own DNS resolution, validated: every address the host resolves to must be public, and
// the socket dials only from that validated set. Validating inside the dial, rather than in a separate
// lookup beforehand, is what defeats DNS rebinding — there is no second resolution for a host to answer
// differently. A hostname with even one private record is refused outright.
const lookupPublicAddress: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "");
    const blocked = addresses.find(({ address }) => isBlockedAddress(address));
    if (blocked) return callback(blockedAddressError(hostname, blocked.address), "");
    if (addresses.length === 0)
      return callback(new Error(`could not resolve host "${hostname}"`), "");
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

// Dials direct, never through a proxy. Server startup may install a global proxy dispatcher for Figma
// API traffic (src/server.ts), and a proxy does its own DNS, out of reach of the lookup above. Cost: in a
// mandatory-egress-proxy environment a url source fails loudly; routing it through a proxy would need
// equivalent validation at the proxy's egress, which we can't do.
const directDispatcher = new Agent({ connect: { lookup: lookupPublicAddress } });

// A literal-IP host never reaches a lookup function (the socket dials it as written), so it is checked
// here. URL.hostname wraps an IPv6 literal in brackets, stripped before classifying it.
function assertPublicLiteralHost(hostname: string): void {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) throw blockedAddressError(host, host);
}

function parseHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`not a valid url: ${JSON.stringify(raw)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `unsupported url scheme "${url.protocol}" — only http and https urls are fetched`,
    );
  }
  return url;
}

/** Validate the url and host, follow redirects re-guarding each hop, and read at most maxBytes. */
export async function fetchPublicBytes(
  rawUrl: string,
  { maxBytes, timeoutMs, signal }: { maxBytes: number; timeoutMs: number; signal?: AbortSignal },
): Promise<Uint8Array> {
  // One deadline for the whole download, every redirect hop and the body included.
  const deadline = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  let target = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    signal?.throwIfAborted();
    const url = parseHttpUrl(target);
    assertPublicLiteralHost(url.hostname);
    const res = await fetch(url, {
      dispatcher: directDispatcher,
      redirect: "manual",
      signal: deadline,
    }).catch((err: unknown) => {
      // undici reports every connection failure as a bare "fetch failed" with the reason as `cause`;
      // surface the reason, which is what names a blocked host.
      throw err instanceof TypeError && err.cause instanceof Error ? err.cause : err;
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`redirect (${res.status}) with no Location header`);
      await res.body?.cancel();
      target = new URL(location, url).toString(); // re-guarded on the next loop iteration
      continue;
    }
    if (!res.ok) throw new Error(`fetch failed with status ${res.status}`);
    return await readBodyWithLimit(res, maxBytes);
  }
  throw new Error(`too many redirects (>${MAX_REDIRECTS})`);
}
