/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// A variable font (Inter is one) reads back with Figma's variationSettings beside family and style.
// flcm chooses only family and style, so a live test compares those and leaves the axes to Figma.
export function chosenFont(fontName: FontName | typeof figma.mixed): { family: string; style: string } | typeof figma.mixed {
  if (fontName === figma.mixed) return fontName;
  return { family: fontName.family, style: fontName.style };
}
