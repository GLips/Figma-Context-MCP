/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The trusted server-side byte sources for flcm media — the trust boundary in the write path. The
// Figma sandbox holds manifest allowedDomains:["none"] and can reach nothing, so an agent's
// `flcm.image(src)` or `flcm.video(src)` is inert until this module loads the bytes and the kind's
// policy validates them; the bridge answers the sandbox's mid-run CHANNEL_REQUEST with them. Three
// sources, one dispatch: an http(s) url through the guarded fetch (guarded-fetch.ts), a LOCAL FILE
// PATH through the run's asset-root-contained read (contained-file.ts), and an upload handle, whose
// bytes went through the same policy at intake (media-intake.ts).
// Because the model — via the untrusted plugin — picks the source, every path defends against a
// hostile one; "read a file the plugin names" is an arbitrary-file-read primitive unless the root
// check holds.
import { CLI_NAME } from "~/utils/cli-help.js";
import { CapabilityFailure } from "./channel-failure.js";
import { AssetRootUnusableError, OutsideAssetRootError } from "./contained-file.js";
import { fetchPublicBytes } from "./guarded-fetch.js";
import { mediaSourceKind, UPLOAD_TTL_MS, type MediaUploadStore } from "./media-intake.js";
import type { ChannelRunContext } from "./run-ledger.js";

export type MediaKind = "image" | "video";

/** One kind of media: the bytes a source may carry, and what makes them fit for Figma. */
export interface MediaPolicy {
  kind: MediaKind;
  /** The most bytes one source may carry, enforced while reading, before `process` sees any. */
  maxBytes: number;
  /** Validate raw bytes and turn them into the base64 Figma is handed; throws saying why not. */
  process(bytes: Uint8Array, signal?: AbortSignal): Promise<string>;
  /** How long a url source may take to download, body included. */
  fetchTimeoutMs: number;
  /** The formats it takes, as "a PNG, JPEG or GIF", for the remedy a failure gives. */
  accepts: string;
}

/** A source string to Figma-ready base64, or a CapabilityFailure naming the source and the fix. */
export type MediaSourceFetcher = (
  source: string,
  run: ChannelRunContext,
  signal?: AbortSignal,
) => Promise<string>;

/**
 * A source the agent named that didn't load, as the agent's own failure: the run's end, when that is
 * what stopped it, is not.
 */
function mediaSourceFailure(
  kind: MediaKind,
  source: string,
  err: unknown,
  remedy: string,
  signal?: AbortSignal,
): CapabilityFailure {
  if (signal?.aborted) {
    return new CapabilityFailure(
      "run-ended",
      `the run ended before the ${kind} ${JSON.stringify(source)} loaded.`,
    );
  }
  // Reasons come from several layers, some ending their sentence and some not.
  const reason = (err instanceof Error ? err.message : String(err)).replace(/\.$/, "");
  return new CapabilityFailure(
    "authoring",
    `the ${kind} ${JSON.stringify(source)} could not be loaded: ${reason}. ${remedy}.`,
  );
}

/**
 * The source dispatch for one media kind: urls through the guarded fetch, paths through the run's
 * contained read, upload handles through the store under the run's grant. `uploads` is null for a
 * runtime that takes no uploads (CLI execute), whose store could only ever answer "unknown".
 */
export function createMediaSourceFetcher(
  policy: MediaPolicy,
  { uploads }: { uploads: { store: MediaUploadStore; port: () => number | null } | null },
): MediaSourceFetcher {
  const { kind } = policy;
  // The agent's fix is to bring the file to the root, never to move the root: the root is the
  // user's boundary. Only a runtime that holds uploads can send the agent to the upload command; a
  // CLI execute run reads its own --asset-root, which the agent chose on the command line.
  const outOfRootRemedy = (assetRoot: string) =>
    `Copy the file into ${assetRoot} (the asset root), for example into a scratch folder under it, and pass its new path` +
    (uploads
      ? `, or, with shell access, run \`npx ${CLI_NAME} upload <file>\`, which reads the file on ` +
        `your side and prints a handle to pass to flcm.${kind} in its place. The asset root is the ` +
        "user's own setting (--asset-root or FRAMELINK_ASSET_ROOT on the server): leave it as it is"
      : ", or rerun execute with --asset-root set to a directory that holds it");
  // Still authoring: the agent's next call can carry an https url (or an upload handle) instead.
  const unusableRootRemedy = uploads
    ? "Report it to the user: the server's --asset-root must name a directory. Until then, pass " +
      `an https url, or run \`npx ${CLI_NAME} upload <file>\` and pass the handle it prints`
    : "Rerun execute with --asset-root set to a directory that holds the file";

  return async (source, run, signal) => {
    const sourceKind = mediaSourceKind(source);
    if (sourceKind === "url") {
      try {
        return await policy.process(
          await fetchPublicBytes(source, {
            maxBytes: policy.maxBytes,
            timeoutMs: policy.fetchTimeoutMs,
            signal,
          }),
          signal,
        );
      } catch (err) {
        throw mediaSourceFailure(
          kind,
          source,
          err,
          `Check that the url serves ${policy.accepts} from a public host, or use another ${kind}`,
          signal,
        );
      }
    }
    if (sourceKind === "path") {
      if (!run.readAssetFile)
        throw new CapabilityFailure(
          "authoring",
          `the ${kind} ${JSON.stringify(source)} is a local file path, and this run may not read ` +
            "local files. Pass an https url instead.",
        );
      try {
        return await policy.process(
          await run.readAssetFile(source, { maxBytes: policy.maxBytes, signal }),
          signal,
        );
      } catch (err) {
        throw mediaSourceFailure(
          kind,
          source,
          err,
          err instanceof OutsideAssetRootError
            ? outOfRootRemedy(err.assetRoot)
            : err instanceof AssetRootUnusableError
              ? unusableRootRemedy
              : `Check that the path names ${policy.accepts} file under the asset root`,
          signal,
        );
      }
    }
    if (!uploads) {
      throw new CapabilityFailure(
        "authoring",
        "an upload handle only works on the MCP server that issued it, not in an execute run. " +
          "Pass the file's path instead, with --asset-root set to a directory that holds it.",
      );
    }
    const redemption = uploads.store.redeem(source, run.uploadHandles);
    const handle = `the upload handle ${JSON.stringify(source)}`;
    if ("base64" in redemption) {
      if (redemption.kind === kind) return redemption.base64;
      throw new CapabilityFailure(
        "authoring",
        `${handle} holds ${redemption.kind === "video" ? "a video" : "an image"}, not ${kind === "video" ? "a video" : "an image"}. Pass it to flcm.${redemption.kind} instead.`,
      );
    }
    if (redemption.refused === "not-named-in-script") {
      throw new CapabilityFailure(
        "authoring",
        `${handle} is not written in this run's script, and a run can only use the handles its ` +
          "code names literally. Write the handle into the script as the upload command printed " +
          "it, not assembled from parts at run time.",
      );
    }
    const port = uploads.port();
    // Several servers can run in one project, and the upload command can't tell which one is the
    // agent's; naming this server's port makes the retry certain instead of a guess.
    const reupload =
      port === null
        ? "Upload the file again for a fresh handle."
        : `Run \`npx ${CLI_NAME} upload <file> --port ${port}\` for a fresh one: this server takes ` +
          "uploads on that port, and a handle from another server doesn't work here.";
    throw new CapabilityFailure(
      "authoring",
      `${handle} is unknown to this server or has expired (a handle lasts ` +
        `${UPLOAD_TTL_MS / 60_000} minutes, on the server that issued it). ${reupload}`,
    );
  };
}
