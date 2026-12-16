/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The server-side image trust boundary. Its load-bearing guards are testable without the internet:
// isBlockedAddress (SSRF range classification) against literal IPs, the connect-time lookup against a
// loopback hostname, and processImageBytes (magic-byte type check, header pixel cap, 4096px downscale)
// against built buffers. A regression in any is exactly the silent-hole class the guard exists to stop.
// Redirect and streaming plumbing is verified by hand and review.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createJimp } from "@jimp/core";
import png from "@jimp/js-png";
import { IMAGE_MEDIA, processImageBytes } from "~/commercial/plugin-bridge/images.js";
import { isBlockedAddress } from "~/commercial/plugin-bridge/guarded-fetch.js";
import { createMediaSourceFetcher } from "~/commercial/plugin-bridge/media-sources.js";
import { NO_RUN_CONTEXT } from "~/commercial/plugin-bridge/run-ledger.js";

const Jimp = createJimp({ formats: [png] });

async function makePng(width: number, height: number): Promise<Uint8Array> {
  const image = new Jimp({ width, height, color: 0xff0000ff });
  return new Uint8Array(await image.getBuffer("image/png"));
}

test("isBlockedAddress blocks loopback, private, link-local, CGNAT, and v4-mapped-v6 — allows public", () => {
  // Blocked: every non-public unicast range an SSRF would target.
  for (const ip of [
    "127.0.0.1", // loopback
    "10.0.0.1", // private A
    "172.16.5.4", // private B
    "192.168.1.1", // private C
    "169.254.10.10", // link-local
    "100.64.0.1", // carrier-grade NAT
    "0.0.0.0", // unspecified
    "::1", // v6 loopback
    "fe80::1", // v6 link-local
    "fc00::1", // v6 unique-local
    "::ffff:10.0.0.1", // private v4 smuggled as v4-mapped v6
  ]) {
    assert.equal(isBlockedAddress(ip), true, `expected ${ip} blocked`);
  }
  // Allowed: real public hosts (a CDN, a DNS resolver, a v6 unicast).
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedAddress(ip), false, `expected ${ip} allowed`);
  }
});

test("processImageBytes rejects a non-image payload by magic bytes", async () => {
  await assert.rejects(
    () => processImageBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
    /magic-byte check failed/,
  );
  // An HTML error page served with a 200 must not pass as an image.
  await assert.rejects(
    () => processImageBytes(new TextEncoder().encode("<!DOCTYPE html><html>...")),
    /not a PNG/,
  );
});

test("processImageBytes passes an in-bounds image through byte-for-byte", async () => {
  const bytes = await makePng(64, 48);
  const b64 = await processImageBytes(bytes);
  assert.equal(
    b64,
    Buffer.from(bytes).toString("base64"),
    "in-bounds image should not be re-encoded",
  );
});

// A GIF with `frames` 1×1 images on a width×height screen: Figma's animation budget counts the
// screen, so a tiny file can cross it.
function makeAnimatedGif(width: number, height: number, frames: number): Uint8Array {
  const u16 = (n: number) => [n & 0xff, n >> 8];
  const frame = [
    ...[0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00], // graphic control: 100 ms delay
    ...[0x2c, 0, 0, 0, 0, ...u16(1), ...u16(1), 0x00], // a 1×1 image at the origin
    ...[0x02, 0x02, 0x44, 0x01, 0x00], // its LZW data
  ];
  return new Uint8Array([
    ...new TextEncoder().encode("GIF89a"),
    ...u16(width),
    ...u16(height),
    ...[0x80, 0x00, 0x00, 0, 0, 0, 0xff, 0xff, 0xff], // two-colour global table
    ...Array.from({ length: frames }, () => frame).flat(),
    0x3b,
  ]);
}

test("processImageBytes passes an animated GIF within Figma's budget through untouched", async () => {
  const gif = makeAnimatedGif(1000, 1000, 50);
  assert.deepEqual(Buffer.from(await processImageBytes(gif), "base64"), Buffer.from(gif));
});

test("processImageBytes refuses an animated GIF Figma would flatten to its first frame", async () => {
  await assert.rejects(
    () => processImageBytes(makeAnimatedGif(1000, 1000, 51)),
    /1000×1000 with 51 frames: 51\.0 megapixels .* Figma keeps a GIF animated only up to 50 megapixels/,
  );
  await assert.rejects(
    () => processImageBytes(makeAnimatedGif(5000, 10, 2)),
    /animated and 5000×10, over the 4096px .* keep only its first frame/,
  );
});

test("processImageBytes downscales an oversize image's longest side to the 4096 cap", async () => {
  // 5000x2000 → longest side clamped to 4096, aspect ratio preserved.
  const b64 = await processImageBytes(await makePng(5000, 2000));
  const out = await Jimp.fromBuffer(Buffer.from(b64, "base64"));
  assert.equal(out.width, 4096);
  assert.equal(out.height, Math.round(2000 * (4096 / 5000)));
});

test("processImageBytes rejects a decompression bomb by header dimensions before decoding", async () => {
  // A tiny compressed PNG that DECLARES 8000×8000 (64MP, over the 30MP cap). We don't decode a real 64MP
  // raster — we forge a valid 8-byte signature + IHDR width/height and assert the header check fires first.
  const bomb = new Uint8Array(24);
  bomb.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // PNG signature
  bomb.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR", the first chunk's type
  new DataView(bomb.buffer).setUint32(16, 8000); // IHDR width
  new DataView(bomb.buffer).setUint32(20, 8000); // IHDR height
  await assert.rejects(() => processImageBytes(bomb), /over the 30MP decode cap/);
});

test("processImageBytes sizes a JPEG past fill bytes, and refuses one whose header it can't size", async () => {
  // SOI, then a run of 0xFF fill bytes before an SOF0 declaring 10000×10000 (100MP).
  const filled = new Uint8Array([
    0xff, 0xd8, 0xff, 0xff, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x27, 0x10, 0x27, 0x10, 0x03, 0, 0, 0,
  ]);
  await assert.rejects(() => processImageBytes(filled), /over the 30MP decode cap/);
  // No SOF anywhere: jimp would be left to decode a raster of unknown size, so it never gets the bytes.
  const unsized = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0]);
  await assert.rejects(() => processImageBytes(unsized), /could not read the image's dimensions/);
});

test("an image url refuses a host that resolves to loopback without dialing it", async () => {
  let dialed = false;
  const server = createServer((_req, res) => {
    dialed = true;
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    // "localhost" is not a literal, so only the connect-time lookup can catch it.
    await assert.rejects(
      () =>
        createMediaSourceFetcher(IMAGE_MEDIA, { uploads: null })(
          `http://localhost:${port}/x.png`,
          NO_RUN_CONTEXT,
        ),
      /resolves to a blocked .* address/,
    );
    assert.equal(dialed, false);
  } finally {
    server.close();
  }
});
