/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
import { paintSitesOf, type LiveRef, type WriteImageUrl, type WriteProps, type WriteVideoUrl } from "./ir.js";
import { describeFigmaRefusal, FlcmError } from "./flcm-error.js";
import { requestHostImages, requestHostVideo } from "./host.js";
// Through scene access, so a cancelled run abandons a createVideoAsync that never settles instead of
// holding the verb queue behind it.
import { sceneFigma as figma } from "./scene-access.js";

/**
 * The Figma hash each media paint of a verb resolves to, by mediaKey. Minted before the verb writes
 * anything, so the paint walk (bridge.ts) only looks hashes up: it is synchronous, and a video's
 * upload is not.
 */
export type MediaHashes = Readonly<Record<string, string>>;

/** A media paint's key in MediaHashes: the same source can be loaded as an image and as a video. */
export function mediaKey({ kind, url }: Pick<WriteImageUrl | WriteVideoUrl, "kind" | "url">): string {
  return kind + ":" + url;
}

// Every url-backed media paint in a tree, over the same sites the bridge paints (paintSitesOf).
// A hash-backed image or video already names bytes in the document, so it is no source to load.
function mediaPaintsOf(tree: WriteProps | LiveRef, out: (WriteImageUrl | WriteVideoUrl)[]): void {
  // A live node's paints are its edit delta's, loaded with the live tree (live-tree.ts); its
  // children are this tree's.
  if (!("liveId" in tree)) {
    for (const { stack } of paintSitesOf(tree)) {
      for (const paint of stack) if ((paint.kind === "image" || paint.kind === "video") && "url" in paint) out.push(paint);
    }
  }
  for (const child of tree.children ?? []) mediaPaintsOf(child, out);
}

// Load every media paint in `trees` BEFORE any canvas write — a load failure (blocked url, oversize,
// unreachable, a clip Figma refuses) aborts with zero mutations. Images go in ONE deduped request,
// since one verb owes one round trip for them; each distinct video is its own request, one after
// another, so a run holds one clip's bytes at a time. The awaits are the run's suspension points; a
// cancelled or disconnected run dies here when the host rejects its pending request.
export async function loadMediaForTrees(trees: readonly (WriteProps | LiveRef)[]): Promise<MediaHashes> {
  const paints: (WriteImageUrl | WriteVideoUrl)[] = [];
  for (const tree of trees) mediaPaintsOf(tree, paints);
  const hashes: Record<string, string> = Object.create(null);
  const imageUrls = Array.from(new Set(paints.filter((p) => p.kind === "image").map((p) => p.url)));
  if (imageUrls.length) {
    const bytes = await requestHostImages(imageUrls);
    for (const url of imageUrls) {
      // The server answers every url it was asked for or fails the request, so a miss is its bug —
      // fail loud rather than paint a blank fill.
      if (typeof bytes[url] !== "string") throw new FlcmError("internal", 'the image at "' + url + '" was not downloaded before the call built this layer.');
      hashes[mediaKey({ kind: "image", url })] = uploadImage(url, bytes[url]);
    }
  }
  const videoUrls = Array.from(new Set(paints.filter((p) => p.kind === "video").map((p) => p.url)));
  for (const url of videoUrls) hashes[mediaKey({ kind: "video", url })] = await uploadVideo(url, await requestHostVideo(url));
  return hashes;
}

// Figma's refusal names neither the source nor the spec, so each upload says which media it was.
function uploadImage(url: string, base64: string): string {
  try {
    return figma.createImage(figma.base64Decode(base64)).hash;
  } catch (err) {
    throw new FlcmError("figma", describeFigmaRefusal(err, 'the image "' + url + '"'));
  }
}

// Figma uploads the clip and makes its thumbnail here; its refusal names only the symptom, so the
// failure adds what decides it, which the agent can't see from the sandbox.
async function uploadVideo(url: string, base64: string): Promise<string> {
  try {
    return (await figma.createVideoAsync(figma.base64Decode(base64))).hash;
  } catch (err) {
    // A cancel abandons the upload (sceneFigma); that is the run ending, not Figma refusing the clip.
    if (err instanceof FlcmError && err.kind === "run-ended") throw err;
    throw new FlcmError(
      "figma",
      describeFigmaRefusal(err, 'the video "' + url + '"') + " " +
        "Figma adds video only to files in a paid team (Professional, Organization or Education), and takes MP4, MOV or WebM up to 100 MB. " +
        "If it says it couldn't make the clip's thumbnail, retry with the file's window in front: the same clip has failed that way and then loaded fine.",
    );
  }
}
