/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// An instance's inherited children are an echo the compile drops; a word changed on one is a real
// edit, so it must still land on the live sublayer it names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { component } from "./component.js";
import { render, append } from "./structure.js";
import { get } from "./read.js";

test("a read-modify-write of an instance's tree lands the nested text edit on the live sublayer", async () => {
  const chip = await component({ type: "FRAME", children: [{ type: "FRAME", children: [{ type: "TEXT", text: "Before" }] }] });
  const stamped = await render({ type: "INSTANCE", componentId: chip.id! });
  const holder = await render({ type: "FRAME", left: 400, top: 400 });
  const live: any = await figma.getNodeByIdAsync(stamped.id!);

  const { node } = await get(stamped.id!);
  const echo = JSON.parse(JSON.stringify(node));
  echo.children[0].children[0].text = "After";
  await append(holder.id!, echo);

  assert.equal(live.children[0].children[0].characters, "After");
});
