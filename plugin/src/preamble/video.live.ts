/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Videos, sandbox side: flcm.video is a plain paint value; the verb loads each clip through
// videos.fetch and uploads it with figma.createVideoAsync before it writes, so the fill names a
// videoHash. Figma takes video only in a paid team's file, so these fail in a Starter-team file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { video } from "./value-sugar.js";
import { render } from "./structure.js";
import { get } from "./read.js";
import type { FlcmError } from "./flcm-error.js";

// A 1 s, 64 px H.264 baseline mp4 with no audio:
// ffmpeg -f lavfi -i testsrc=size=64x64:rate=10 -t 1 -pix_fmt yuv420p -c:v libx264 -profile:v baseline -movflags +faststart
const MP4_1S =
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAANLbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAA" +
  "AQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
  "AAAAAgAAAnZ0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAA" +
  "AAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHu" +
  "bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAKABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl" +
  "b0hhbmRsZXIAAAABmW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAA" +
  "AQAAAVlzdGJsAAAAuXN0c2QAAAAAAAAAAQAAAKlhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAA" +
  "AAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAAL2F2Y0MBQsAK/+EAF2dCwArZBCbARAAAAwAEAAAD" +
  "AFA8SJkgAQAFaMuDyyAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAA/oAAAAAAAAAAYc3R0cwAAAAAAAAABAAAACgAA" +
  "BAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAA" +
  "BgAAAAAnAAAAOwAAAE4AAAAvAAAAUgAAAC0AAABJAAAAIAAAAC0AAAAUc3RjbwAAAAAAAAABAAADewAAAGF1ZHRhAAAAWW1l" +
  "dGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABM" +
  "YXZmNjMuMS4xMDIAAAAIZnJlZQAAB/xtZGF0AAACcQYF//9t3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIy" +
  "MiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlk" +
  "ZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MTow" +
  "eDExMSBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9t" +
  "YV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MCBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29m" +
  "ZnNldD0tMiB0aHJlYWRzPTIgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBp" +
  "bnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0wIHdlaWdodHA9MCBrZXlp" +
  "bnQ9MjUwIGtleWludF9taW49MTAgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYg" +
  "bWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9" +
  "MToxLjAwAIAAAAOHZYiEJwxgAICElguLfONxKcCYXlf+ADytes1YKT+uuADwCVQ+kEaUCzf66AB52tWauFJ/XQYcQAA0ByIA" +
  "AIGIAAgKGAEBb0LO4Qjrex93CABozMgITFieqKKBciIgITFCOKKLcicQApfjYBI/QAAgHbNn6M12xbP7HYAsPxzsXZsGDKfG" +
  "aAn98IASAAoAHBAACACAAINoDgKZUFRImfaBPzVYB338BQmYwf74gqEiZ94D03EpSw/EPD/hqDgAEwFDRyW/geBgKyAjLTQO" +
  "vL8IAQAGBoAAghhAAHQQAzpAABIDDJYAvpgsSZwwO6f78quWAL6MBIJGLOAZ8/3/MPrFKeAAAIB2AC2qQKaBPJPWeKAAIB39" +
  "YADzVp1NzX/QXyJiKmOb8j7IHoAaLxYp26lIpn/9eEAAaAHsBgQAAgYgACDOgAFV6dglIX5wYFPzXGkz9ET8wE8YApA9xwYE" +
  "NENlMXOMlag7MxB2h+F4AFxh425fWiP/15mbG7vbK5R1eGhQuZcSxjEoWWH4TEM1/G1avwskMaUS0zMrJnv/Sn0gw4J6wAH0" +
  "AFxmIjJ1FYj/98E5BPnLfrFdppXzJsToVLFZPIf3R8j4LXCH/+C2BwADAAAgJgtBgD4wNlDNMEpMhE9XvKjLjUvLo7LFMRd3" +
  "abdVLxTzK47LWy///9mC4TAcAAyAGA00mQAkawG3kbUP2tR/+d1sv47LxDHhgoBmEBABuDgj/g4gXB98AWG0wkhcwR9FqZ/x" +
  "xeAAIAEwDVepNEPq//xx+FAAEA0AGAB4YAAgJAACAiAAIBgFANCmjQO0Z2wIU1ozz+xKAGhKAGoDDQmk8AnJpHjQoZIlJ/R/" +
  "kAKAIPB4fFHm4n8XE1C0HtAIKzQEjKF+cAOQjAWWwE6MX7PIqXqGEAAWAAECVQ8IAAiAAfAB5kR5i2A6yRRn4QDubOAxJnfA" +
  "ZeeFIFUM9nEbXgEAcx7eIEZZf/hEQB3g4S8HCF+DkB8HRfAFjQyqDTBDTOczr8QDIceImOPhcyzoykQICAAIFCwABAMCAAEA" +
  "0KACbL0HWMrjUADaEI2cD69bgQBvX3waAAawnAAaFR8MtngG6s22gQCCf99hh2coAAcVYoeXin4AfS/9Czrv2G6nq/AAABr4" +
  "8EooiWTst4GCDDggEACAewaosw4ACxuMivMsb/jxgQTAAOi+TTGvc8fMGYCFn/EBIaXAAAAAI0GaOE41CImUxMGPfQjghLbt" +
  "voRwUT2e+aW5oRwTadNIkcvEAAAAN0GaVBuNWKi4KCEsYa+ojX5/GsR0WtYrhiF3wuuW9O1VlO5+OxJNZsviIyJ4axqlVQoT" +
  "Ehgff8AAAABKQZpg3Gpw1w2QMZZmfY/LUflv2lCXDBR/35I+WaoxLJMshmnafrEcMQXeWXtfxhr3OKeifrFcEGNUqqIMt9ml" +
  "95zNAqV+xq4MS+AAAAArQZqA3GrERMFBBjyhr+PtfvrEcEhY3K+tYjhsi/y/3zfyaMS6xHBFm838wAAAAE5BmqBHGrERMMQx" +
  "lkHv32/mGDVy+Y2fSdl1iuHMPst8wjUSHM7039YjhinZb4c/Mz3N8+p0ETZfETT1BBgxVJRVER74rprwvYrSqn0cSYcAAAAp" +
  "QZrAVxqcNcFEY99x/3Zp/BJj/vhrFcEd9j8b3NYjhfGqVVLM/5oNP34AAABFQZrgVxqxETDEYa/Pf/+Y2Py18usRw5JE99hG" +
  "okmsNJvUOfrEcMR9l8MZZBlvXhBudtmqJdYjhfGqVVB+NQZb+Z/FPDulAAAAHEGbAHcasRE1fWI4JLj7L52sR1bWI4JJMJeA" +
  "T4AAAAApQZsgJcanDXDFJ8+fLuTfrFcEk9s9zWI+sVwvm83Jc6QYuPy3mYnCfYA=";

// Run `render` with a host channel that answers each videos.fetch from `respond`, recording sources.
async function renderWithVideos(
  tree: Parameters<typeof render>[0],
  respond: (source: string) => Promise<string>,
): Promise<{ out: Awaited<ReturnType<typeof render>>; sources: string[] }> {
  const sources: string[] = [];
  const g = globalThis as { __flcmHost?: unknown };
  g.__flcmHost = { callStarted: () => 0, callSettled: () => {}, callServer: async (capability: string, source: string) => {
      assert.equal(capability, "videos.fetch");
      sources.push(source);
      return respond(source);
    },
    runCancellation: () => null, onCancelled: () => () => {}, isRunFinished: () => false, scratchNodeCreated: () => {}, scratchNodeRemoved: () => {}, isFigmaShowing: () => true, yieldThread: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
  try {
    return { out: await render(tree), sources };
  } finally {
    delete g.__flcmHost;
  }
}

test("render uploads each distinct clip once and fills with a VIDEO paint", async () => {
  const clip = "clips/demo.mp4";
  const { out, sources } = await renderWithVideos(
    {
      type: "FRAME",
      children: [
        { type: "RECTANGLE", width: 160, height: 90, fill: video(clip, { scaleMode: "FIT", opacity: 0.5 }) },
        { type: "RECTANGLE", width: 160, height: 90, fill: video(clip) },
      ],
    },
    async () => MP4_1S,
  );
  assert.deepEqual(sources, [clip]);
  const [fitted, filled] = (await Promise.all((out.children ?? []).map((c) => figma.getNodeByIdAsync(c.id!)))) as RectangleNode[];
  const paint = (fitted.fills as Paint[])[0] as VideoPaint;
  assert.equal(paint.type, "VIDEO");
  assert.equal(paint.scaleMode, "FIT");
  assert.equal(paint.opacity, 0.5);
  assert.equal(((filled.fills as Paint[])[0] as VideoPaint).videoHash, paint.videoHash);
});

test("bytes Figma can't take as video fail the render as Figma's refusal, before it writes", async () => {
  const before = figma.currentPage.children.length;
  await assert.rejects(
    renderWithVideos({ type: "RECTANGLE", width: 10, height: 10, fill: video("clips/broken.mp4") }, async () => "AAAAGGZ0eXBtcDQy"),
    (err: FlcmError) => err.kind === "figma" && /the video "clips\/broken\.mp4"/.test(err.reason) && /paid team/.test(err.reason),
  );
  assert.equal(figma.currentPage.children.length, before, "a refused upload created nothing");
});

test("a video in an instance override uploads before the write and lands on that sublayer", async () => {
  const built = await render({ type: "FRAME", width: 200, height: 120, children: [{ type: "RECTANGLE", width: 160, height: 90, fill: "#cccccc" }] });
  const comp = figma.createComponentFromNode(await figma.getNodeByIdAsync(built.id));
  const screen = comp.children[0];
  const { out, sources } = await renderWithVideos(
    { type: "INSTANCE", componentId: comp.id, overrides: { [screen.id]: { fill: video("clips/override.mp4") } } },
    async () => MP4_1S,
  );
  assert.deepEqual(sources, ["clips/override.mp4"]);
  const sublayer = (await figma.getNodeByIdAsync("I" + out.id + ";" + screen.id)) as RectangleNode;
  assert.equal((sublayer.fills as Paint[])[0].type, "VIDEO");
});

test("a read shows a video fill as an image fill naming its clip, and pasting it back places the clip", async () => {
  const { out } = await renderWithVideos(
    { type: "RECTANGLE", width: 160, height: 90, fill: video("clips/read.mp4", { scaleMode: "FIT", opacity: 0.5 }) },
    async () => MP4_1S,
  );
  const hash = (((await figma.getNodeByIdAsync(out.id)) as RectangleNode).fills as VideoPaint[])[0].videoHash;
  const { node: read } = await get(out.id);
  const fill = JSON.parse(JSON.stringify(read.fill));
  assert.equal(fill.type, "IMAGE");
  assert.equal(fill.videoRef, hash);
  assert.equal(fill.imageRef, undefined, "no API serves the clip, so a download renders the node instead");
  assert.equal(fill.scaleMode, "FIT");
  assert.equal(fill.opacity, 0.5);

  delete read.id;
  const copy = await render(read);
  const pasted = (((await figma.getNodeByIdAsync(copy.id)) as RectangleNode).fills as VideoPaint[])[0];
  assert.deepEqual([pasted.type, pasted.videoHash, pasted.scaleMode, pasted.opacity], ["VIDEO", hash, "FIT", 0.5]);
});
