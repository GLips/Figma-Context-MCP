/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// The local-file half of the image trust boundary: the asset-root containment and the contained
// read. The root check is THE control here — "read a file the plugin names" is an arbitrary-file-read
// primitive without it — so both escape shapes it must defeat (`../` traversal and a symlink pointing
// out of the root) are pinned against a real tmpdir, as are the read's own refusals (non-file objects,
// oversize). macOS's /tmp→/private/tmp symlink means these tests also exercise the root-realpath step
// for free.
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJimp } from "@jimp/core";
import png from "@jimp/js-png";
import { IMAGE_MEDIA } from "~/commercial/plugin-bridge/images.js";
import { MediaUploadStore, mediaSourceKind } from "~/commercial/plugin-bridge/media-intake.js";
import { createMediaSourceFetcher } from "~/commercial/plugin-bridge/media-sources.js";
import { NO_RUN_CONTEXT } from "~/commercial/plugin-bridge/run-ledger.js";
import { createContainedFileReader } from "~/commercial/plugin-bridge/contained-file.js";

const Jimp = createJimp({ formats: [png] });

async function makePng(width: number, height: number): Promise<Uint8Array> {
  const image = new Jimp({ width, height, color: 0xff0000ff });
  return new Uint8Array(await image.getBuffer("image/png"));
}

/** Run `body` against a fresh tmp root, cleaning up whatever it created. */
async function withRoot(body: (root: string, outer: string) => Promise<void>): Promise<void> {
  const outer = await mkdtemp(join(tmpdir(), "flcm-assets-"));
  const root = join(outer, "root");
  await mkdir(root);
  try {
    await body(root, outer);
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
}

// A server that takes uploads, reading paths under `root`, as one run's image source.
const imageReaderFor = (root: string) => {
  const fetchImage = createMediaSourceFetcher(IMAGE_MEDIA, {
    uploads: { store: new MediaUploadStore(), port: () => null },
  });
  const run = { ...NO_RUN_CONTEXT, readAssetFile: createContainedFileReader(root) };
  return (source: string, signal?: AbortSignal) => fetchImage(source, run, signal);
};

// The remedy brings the file to the root, naming it, and leaves the user's --asset-root alone.
const refusesOutsideRoot = (root: string) => (err: Error) =>
  err.message.includes(`outside the asset root (${root})`) &&
  err.message.includes(
    `Copy the file into ${root} (the asset root), for example into a scratch folder under it, and pass its new path`,
  ) &&
  err.message.includes("user's own setting");

test("mediaSourceKind: http(s) urls are remote, upload handles are uploads, the rest are paths", () => {
  assert.equal(mediaSourceKind("https://cdn.example.com/a.png"), "url");
  assert.equal(mediaSourceKind("HTTP://cdn.example.com/a.png"), "url");
  assert.equal(mediaSourceKind("flcm-upload:abc"), "upload");
  assert.equal(mediaSourceKind("assets/logo.png"), "path");
  assert.equal(mediaSourceKind("./logo.png"), "path");
  assert.equal(mediaSourceKind("/abs/path/logo.png"), "path");
});

test("a real png inside the root round-trips to base64", async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, "assets"));
    await writeFile(join(root, "assets", "logo.png"), await makePng(4, 4));
    const b64 = await imageReaderFor(root)("assets/logo.png");
    assert.deepEqual(
      new Uint8Array(Buffer.from(b64, "base64").subarray(0, 4)),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      "returns png bytes",
    );
  });
});

test("`../` traversal to a file outside the root is refused, naming the root", async () => {
  await withRoot(async (root, outer) => {
    await writeFile(join(outer, "secret.png"), await makePng(4, 4));
    await assert.rejects(imageReaderFor(root)("../secret.png"), refusesOutsideRoot(root));
  });
});

test("an absolute path outside the root is refused (path.resolve keeps it absolute)", async () => {
  await withRoot(async (root, outer) => {
    const secret = join(outer, "secret.png");
    await writeFile(secret, await makePng(4, 4));
    await assert.rejects(imageReaderFor(root)(secret), refusesOutsideRoot(root));
  });
});

test("a symlink inside the root pointing outside is refused, naming the root", async () => {
  await withRoot(async (root, outer) => {
    await writeFile(join(outer, "secret.png"), await makePng(4, 4));
    await symlink(join(outer, "secret.png"), join(root, "innocent.png"));
    await assert.rejects(imageReaderFor(root)("innocent.png"), refusesOutsideRoot(root));
  });
});

test("a symlink inside the root pointing back inside it still resolves", async () => {
  await withRoot(async (root) => {
    await writeFile(join(root, "real.png"), await makePng(4, 4));
    await symlink(join(root, "real.png"), join(root, "alias.png"));
    const b64 = await imageReaderFor(root)("alias.png");
    assert.ok(b64.length > 0, "a contained symlink is a legitimate asset, not an escape");
  });
});

test("a directory is refused by the open handle's own stat, not by a path check", async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, "assets"));
    await assert.rejects(imageReaderFor(root)("assets"), /is not a file/);
  });
});

test("a file over the byte cap is refused by the bounded read", async () => {
  await withRoot(async (root) => {
    // 13MiB of zeros — past MAX_IMAGE_BYTES (12MiB), so the read stops at the cap-sized buffer and the
    // (cap + 1)th byte is what proves it was over. Never reaches the decoder.
    await writeFile(join(root, "huge.png"), Buffer.alloc(13 * 1024 * 1024));
    await assert.rejects(imageReaderFor(root)("huge.png"), /over the \d+-byte cap/);
  });
});

test("a missing file fails naming the root, not a bare ENOENT", async () => {
  await withRoot(async (root) => {
    await assert.rejects(
      imageReaderFor(root)("nope.png"),
      (err: Error) =>
        err.message.includes("no such file under the asset root") && err.message.includes(root),
    );
  });
});

test("an asset root that is no directory sends the agent to the user, not to its own path", async () => {
  await withRoot(async (root) => {
    const notADirectory = join(root, "assets.txt");
    await writeFile(notADirectory, "");
    await assert.rejects(imageReaderFor(notADirectory)("logo.png"), (err: Error) => {
      assert.match(err.message, /the asset root \(.*assets\.txt\) is not a directory/);
      assert.match(err.message, /Report it to the user: the server's --asset-root/);
      assert.doesNotMatch(err.message, /Check that the path/);
      return true;
    });
  });
});

test("the canonical root is pinned once, so retargeting a root symlink can't move the boundary", async () => {
  await withRoot(async (outerRoot, outer) => {
    const realA = join(outer, "a");
    const realB = join(outer, "b");
    await mkdir(realA);
    await mkdir(realB);
    await writeFile(join(realA, "logo.png"), await makePng(4, 4));
    await writeFile(join(realB, "logo.png"), await makePng(8, 8));
    const rootLink = join(outerRoot, "link");
    await symlink(realA, rootLink);

    const read = imageReaderFor(rootLink);
    await read("logo.png"); // pins realA as the boundary

    // Retarget the root at b/ and remove a/'s copy: if the root were re-resolved per request, this
    // read would now succeed out of b/. Pinned, it looks in a/ and finds nothing.
    await rm(join(realA, "logo.png"));
    await rm(rootLink);
    await symlink(realB, rootLink);
    await assert.rejects(read("logo.png"), /no such file under the asset root/);
  });
});
