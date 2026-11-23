import type {
  SnapshotBackgroundBlurEffect,
  SnapshotEffect,
  SnapshotLayerBlurEffect,
  SnapshotNoiseEffect,
  SnapshotVector,
} from "../snapshot.js";
import { brandCssValue, type CssBranded } from "./brand.js";
import {
  cssColorFromSnapshot,
  parseCssColor,
  printCssColor,
  readCssColor,
  type CssColor,
} from "./color.js";
import { CssValueError } from "./errors.js";
import { dispatchByKind, type KindHandlerTable } from "./handler-table.js";
import { parseCssComponentValues, type CssComponentValue } from "./lexer.js";
import { formatCssNumber, roundCssNumber } from "./number.js";

/**
 * Figma's blur radius is twice CSS blur()'s: a Figma layer blur of 32 renders as CSS blur(16px)
 * (Figma's own Dev Mode prints it so). Only filter/backdropFilter text crosses this factor; a
 * shadow's blur is 1:1, and the beyond-CSS effects carry Figma's own radii.
 */
const FIGMA_BLUR_RADIUS_PER_CSS_BLUR = 2;

// ---- the printed shapes: the one definition the read's types and the write's input derive from ----

export type CssNoiseType = "monotone" | "duotone" | "multitone";

export interface PrintedCssGlass {
  lightIntensity: number;
  lightAngle: number;
  refraction: number;
  depth: number;
  dispersion: number;
  radius: number;
}

interface PrintedCssNoiseBase {
  color: string;
  noiseSize: number;
  density: number;
}
/** A noise's second colour belongs to duotone and its opacity to multitone, and nowhere else. */
export type PrintedCssNoise = PrintedCssNoiseBase &
  (
    | { type: "monotone" }
    | { type: "duotone"; secondaryColor: string }
    | { type: "multitone"; opacity: number }
  );

export interface PrintedCssTexture {
  noiseSize: number;
  radius: number;
  clipToShape: boolean;
}

/** `endRadius` is reached at `endOffset`; offsets are the node's 0–1 object space. */
export interface PrintedCssProgressiveBlur {
  startRadius: number;
  endRadius: number;
  startOffset: { x: number; y: number };
  endOffset: { x: number; y: number };
}

/** The effects CSS spells, as CSS property text. */
export interface PrintedCssStringEffects {
  boxShadow?: string;
  textShadow?: string;
  filter?: string;
  backdropFilter?: string;
}

/** The effects CSS has no word for, as objects of Figma's own values. */
export interface PrintedCssBeyondEffects {
  glass?: PrintedCssGlass;
  noise?: PrintedCssNoise;
  texture?: PrintedCssTexture;
  progressiveBlur?: PrintedCssProgressiveBlur;
  progressiveBackgroundBlur?: PrintedCssProgressiveBlur;
}

/** An effect stack as the read prints it, and as a write takes it back. */
export type PrintedCssEffects = PrintedCssStringEffects & PrintedCssBeyondEffects;

/**
 * A noise as a write takes it: every field optional, a missing type meaning monotone. Each extra
 * field types only beside the type it belongs to, as the codec refuses it anywhere else.
 */
export type CssNoiseInput = Partial<PrintedCssNoiseBase> &
  (
    | { type?: "monotone"; secondaryColor?: never; opacity?: never }
    | { type: "duotone"; secondaryColor?: string; opacity?: never }
    | { type: "multitone"; opacity?: number; secondaryColor?: never }
  );

/** What a write takes: the printed bag, with every beyond-CSS field optional (a gap takes its default). */
export type CssEffectsInput = PrintedCssStringEffects & {
  [K in Exclude<keyof PrintedCssBeyondEffects, "noise">]?: Partial<
    NonNullable<PrintedCssBeyondEffects[K]>
  >;
} & { noise?: CssNoiseInput };

// Records, not arrays, so a key added to a printed shape fails to compile here until it is listed.
const STRING_EFFECT_KEYS: Readonly<Record<keyof PrintedCssStringEffects, true>> = {
  boxShadow: true,
  textShadow: true,
  filter: true,
  backdropFilter: true,
};
const BEYOND_EFFECT_KEYS: Readonly<Record<keyof PrintedCssBeyondEffects, true>> = {
  glass: true,
  noise: true,
  texture: true,
  progressiveBlur: true,
  progressiveBackgroundBlur: true,
};
/** Every key an effects bag takes, in the order a read prints and a write stacks them. */
export const CSS_EFFECTS_BAG_KEYS: readonly (keyof PrintedCssEffects)[] = [
  ...(Object.keys(STRING_EFFECT_KEYS) as (keyof PrintedCssStringEffects)[]),
  ...(Object.keys(BEYOND_EFFECT_KEYS) as (keyof PrintedCssBeyondEffects)[]),
];

// ---- the neutral value ----

interface CssShadowFields {
  readonly x: number;
  readonly y: number;
  /** 1:1 with Figma's shadow radius. */
  readonly blur: number;
  readonly spread: number;
  readonly color: CssColor;
}
export interface CssDropShadowValue extends CssShadowFields {
  readonly kind: "dropShadow";
}
export interface CssInnerShadowValue extends CssShadowFields {
  readonly kind: "innerShadow";
}
/** A uniform blur, in Figma's radius (FIGMA_BLUR_RADIUS_PER_CSS_BLUR × the CSS blur()). */
export interface CssLayerBlurValue {
  readonly kind: "layerBlur";
  readonly figmaRadius: number;
}
export interface CssBackgroundBlurValue {
  readonly kind: "backgroundBlur";
  readonly figmaRadius: number;
}
export interface CssGlassValue extends Readonly<PrintedCssGlass> {
  readonly kind: "glass";
}
/** Its colours are codec colours where the printed noise carries text. */
export type CssNoiseVariant =
  | { readonly type: "monotone" }
  | { readonly type: "duotone"; readonly secondaryColor: CssColor }
  | { readonly type: "multitone"; readonly opacity: number };
export interface CssNoiseValue {
  readonly kind: "noise";
  readonly color: CssColor;
  readonly noiseSize: number;
  readonly density: number;
  readonly variant: CssNoiseVariant;
}
export interface CssTextureValue extends Readonly<PrintedCssTexture> {
  readonly kind: "texture";
}
export interface CssProgressiveLayerBlurValue extends Readonly<PrintedCssProgressiveBlur> {
  readonly kind: "progressiveLayerBlur";
}
export interface CssProgressiveBackgroundBlurValue extends Readonly<PrintedCssProgressiveBlur> {
  readonly kind: "progressiveBackgroundBlur";
}

type CssEffectValue =
  | CssDropShadowValue
  | CssInnerShadowValue
  | CssLayerBlurValue
  | CssBackgroundBlurValue
  | CssGlassValue
  | CssNoiseValue
  | CssTextureValue
  | CssProgressiveLayerBlurValue
  | CssProgressiveBackgroundBlurValue;

/** One effect, top-first in a stack as CSS orders it. */
export type CssEffect = CssBranded<"CssEffect", CssEffectValue>;

const makeCssEffect = (value: CssEffectValue): CssEffect => brandCssValue("CssEffect", value);

// ---- defaults a write's gaps take ----

const GLASS_DEFAULTS: PrintedCssGlass = {
  lightIntensity: 0.5,
  lightAngle: 130,
  refraction: 0.25,
  depth: 12,
  dispersion: 0.08,
  radius: 4,
};
const NOISE_DEFAULTS = {
  color: "rgba(0, 0, 0, 0.4)",
  noiseSize: 1,
  density: 0.2,
  secondaryColor: "rgba(255, 255, 255, 0.4)",
  opacity: 0.5,
} as const;
const TEXTURE_DEFAULTS: PrintedCssTexture = { noiseSize: 3, radius: 6, clipToShape: true };
const PROGRESSIVE_BLUR_DEFAULTS: PrintedCssProgressiveBlur = {
  startRadius: 0,
  endRadius: 20,
  startOffset: { x: 0, y: 0 },
  endOffset: { x: 0, y: 1 },
};

// ---- field checks, shared by a written object and a pasted native effect ----

/** A refusal of one field of a structured effect, tagged with the field's path. */
function fieldError(field: string, value: unknown, expected: string): CssValueError {
  const error = CssValueError.notText(value, expected);
  error.field = field;
  return error;
}

type NumberRule = { min?: number; max?: number; what: string };
const ANY_NUMBER: NumberRule = { what: "a number" };
const UNIT_INTERVAL: NumberRule = { min: 0, max: 1, what: "a number 0–1" };
const NON_NEGATIVE: NumberRule = { min: 0, what: "a number ≥ 0" };
// Figma silently clamps a smaller glass depth up to 1 [verified live], so it is refused instead.
const GLASS_DEPTH: NumberRule = {
  min: 1,
  what: "a number ≥ 1 (Figma would clamp a smaller depth to 1)",
};

function checkedNumber(value: unknown, field: string, rule: NumberRule): number {
  const ok =
    typeof value === "number" &&
    Number.isFinite(value) &&
    (rule.min === undefined || value >= rule.min) &&
    (rule.max === undefined || value <= rule.max);
  if (!ok) throw fieldError(field, value, rule.what);
  return value as number;
}

function checkedVector(value: unknown, field: string): { x: number; y: number } {
  const keys = typeof value === "object" && value !== null ? Object.keys(value) : [];
  if (keys.length !== 2 || !keys.includes("x") || !keys.includes("y")) {
    throw fieldError(field, value, "an { x, y } point in the node's 0–1 object space");
  }
  const { x, y } = value as Record<"x" | "y", unknown>;
  return {
    x: checkedNumber(x, field + ".x", ANY_NUMBER),
    y: checkedNumber(y, field + ".y", ANY_NUMBER),
  };
}

function checkedBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw fieldError(field, value, "true or false");
  return value;
}

const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

/** `input` as an object holding only keys of `fields`, an unknown key refused by name. */
function refuseUnknownFields(
  input: unknown,
  name: string,
  fields: object,
): Readonly<Record<string, unknown>> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw fieldError(
      name,
      input,
      `an object of ${name} fields (${Object.keys(fields).join(", ")})`,
    );
  }
  const unknown = Object.keys(input).find((key) => !has(fields, key));
  if (unknown !== undefined) {
    throw fieldError(
      `${name}.${unknown}`,
      unknown,
      `one of ${name}'s fields: ${Object.keys(fields).join(", ")}`,
    );
  }
  return input as Readonly<Record<string, unknown>>;
}

/** Every field of `fields` in `rules`, a gap taking `defaults`, an unknown key refused by name. */
function readFields<T extends object>(
  input: unknown,
  name: string,
  defaults: T,
  rules: { readonly [K in keyof T]: (value: unknown, field: string) => T[K] },
): T {
  refuseUnknownFields(input, name, rules);
  const out = {} as T;
  for (const key of Object.keys(rules) as (keyof T & string)[]) {
    const given = (input as Record<string, unknown>)[key];
    out[key] = given === undefined ? defaults[key] : rules[key](given, `${name}.${key}`);
  }
  return out;
}

const number = (rule: NumberRule) => (value: unknown, field: string) =>
  checkedNumber(value, field, rule);

const GLASS_RULES = {
  lightIntensity: number(UNIT_INTERVAL),
  lightAngle: number(ANY_NUMBER),
  refraction: number(UNIT_INTERVAL),
  depth: number(GLASS_DEPTH),
  dispersion: number(UNIT_INTERVAL),
  radius: number(NON_NEGATIVE),
};
const TEXTURE_RULES = {
  noiseSize: number(NON_NEGATIVE),
  radius: number(NON_NEGATIVE),
  clipToShape: checkedBoolean,
};
const PROGRESSIVE_BLUR_RULES = {
  startRadius: number(NON_NEGATIVE),
  endRadius: number(NON_NEGATIVE),
  startOffset: checkedVector,
  endOffset: checkedVector,
};

type FigmaNoiseType = SnapshotNoiseEffect["noiseType"];

const FIGMA_NOISE_TYPE_BY_CSS: Readonly<Record<CssNoiseType, FigmaNoiseType>> = {
  monotone: "MONOTONE",
  duotone: "DUOTONE",
  multitone: "MULTITONE",
};
const CSS_NOISE_TYPE_BY_FIGMA: Readonly<Record<FigmaNoiseType, CssNoiseType>> = {
  MONOTONE: "monotone",
  DUOTONE: "duotone",
  MULTITONE: "multitone",
};

/** A noise keyword as Figma's `noiseType`. */
export function figmaNoiseTypeFromCss(type: CssNoiseType): FigmaNoiseType {
  return FIGMA_NOISE_TYPE_BY_CSS[type];
}

/** Figma's `noiseType` as the noise keyword, or undefined for a name Figma doesn't use. */
function cssNoiseTypeFromFigma(name: string): CssNoiseType | undefined {
  return has(CSS_NOISE_TYPE_BY_FIGMA, name)
    ? CSS_NOISE_TYPE_BY_FIGMA[name as FigmaNoiseType]
    : undefined;
}

// Records, so a field added to the printed noise fails to compile here until it is listed.
const NOISE_FIELDS: Readonly<
  Record<keyof PrintedCssNoiseBase | "type" | "secondaryColor" | "opacity", true>
> = {
  type: true,
  color: true,
  noiseSize: true,
  density: true,
  secondaryColor: true,
  opacity: true,
};
const NOISE_NUMBER_RULES = {
  noiseSize: number(NON_NEGATIVE),
  density: number(UNIT_INTERVAL),
};
const NOISE_OPACITY = number(UNIT_INTERVAL);

function readNoiseColor(value: unknown, field: string): CssColor {
  return CssValueError.inField(field, () => parseCssColor(value));
}

/** A noise, its extra field checked against its type: a combination Figma would ignore is refused. */
function readNoise(input: unknown): CssNoiseValue {
  const given = refuseUnknownFields(input, "noise", NOISE_FIELDS);
  const type = given.type ?? "monotone";
  if (typeof type !== "string" || !has(FIGMA_NOISE_TYPE_BY_CSS, type)) {
    throw fieldError("noise.type", type, '"monotone", "duotone" or "multitone"');
  }
  if (type !== "duotone" && given.secondaryColor !== undefined) {
    throw fieldError(
      "noise.secondaryColor",
      given.secondaryColor,
      `no secondaryColor: only a duotone noise has one, and this one is ${type}`,
    );
  }
  if (type !== "multitone" && given.opacity !== undefined) {
    throw fieldError(
      "noise.opacity",
      given.opacity,
      `no opacity: only a multitone noise has one, and this one is ${type} (vary density or the color's alpha)`,
    );
  }
  const variant: CssNoiseVariant =
    type === "duotone"
      ? {
          type,
          secondaryColor: readNoiseColor(
            given.secondaryColor ?? NOISE_DEFAULTS.secondaryColor,
            "noise.secondaryColor",
          ),
        }
      : type === "multitone"
        ? { type, opacity: NOISE_OPACITY(given.opacity ?? NOISE_DEFAULTS.opacity, "noise.opacity") }
        : { type: "monotone" };
  return {
    kind: "noise",
    color: readNoiseColor(given.color ?? NOISE_DEFAULTS.color, "noise.color"),
    noiseSize: NOISE_NUMBER_RULES.noiseSize(
      given.noiseSize ?? NOISE_DEFAULTS.noiseSize,
      "noise.noiseSize",
    ),
    density: NOISE_NUMBER_RULES.density(given.density ?? NOISE_DEFAULTS.density, "noise.density"),
    variant,
  };
}

// ---- parse the CSS strings ----

type Group = readonly CssComponentValue[];

function splitCommaGroups(
  text: string,
  values: readonly CssComponentValue[],
  what: string,
): Group[] {
  const groups: CssComponentValue[][] = [[]];
  for (const value of values) {
    if (value.kind === "comma") groups.push([]);
    else groups[groups.length - 1].push(value);
  }
  const emptyAt = groups.findIndex((group) => group.length === 0);
  if (emptyAt !== -1) {
    const comma = values.filter((value) => value.kind === "comma")[Math.max(0, emptyAt - 1)];
    throw new CssValueError(text, comma?.offset ?? text.length, what);
  }
  return groups;
}

/** A px length, or the unitless 0 CSS lets an author write without one. */
function readPx(value: CssComponentValue): number | undefined {
  if (value.kind === "dimension" && value.unit === "px") return value.value;
  if (value.kind === "number" && value.value === 0) return 0;
  return undefined;
}

const isLengthShaped = (value: CssComponentValue) =>
  value.kind === "dimension" || value.kind === "number" || value.kind === "percentage";

const isNone = (values: readonly CssComponentValue[]) =>
  values.length === 1 && values[0].kind === "ident" && values[0].keyword === "none";

type ShadowProperty = "boxShadow" | "textShadow";
const SHADOW_FORMS: Readonly<Record<ShadowProperty, { lengths: string; max: number }>> = {
  boxShadow: { lengths: "<x> <y> [<blur> [<spread>]]", max: 4 },
  textShadow: { lengths: "<x> <y> [<blur>]", max: 3 },
};

/**
 * One shadow: `inset`, a run of 2–4 px lengths and a colour, in any order, as CSS takes them. A
 * missing colour means currentColor, which nothing here can resolve, so it is refused.
 */
function readShadow(text: string, group: Group, property: ShadowProperty): CssEffect {
  const form = SHADOW_FORMS[property];
  let inset = false;
  let color: CssColor | undefined;
  let lengths: number[] | undefined;
  let lastWasLength = false;
  for (const value of group) {
    if (value.kind === "ident" && value.keyword === "inset") {
      if (property === "textShadow") {
        throw new CssValueError(
          text,
          value.offset,
          "no inset: text-shadow has none; write an inner shadow in boxShadow",
        );
      }
      if (inset) throw new CssValueError(text, value.offset, "one inset per shadow");
      inset = true;
      lastWasLength = false;
    } else if (isLengthShaped(value)) {
      const px = readPx(value);
      if (px === undefined) {
        throw new CssValueError(
          text,
          value.offset,
          "a px length (a bare number other than 0 needs px; em and % are not read)",
        );
      }
      if (lengths && !lastWasLength)
        throw new CssValueError(
          text,
          value.offset,
          `the shadow's lengths together: ${form.lengths}`,
        );
      lengths ??= [];
      lengths.push(px);
      if (lengths.length > form.max)
        throw new CssValueError(text, value.offset, `at most ${form.max} lengths: ${form.lengths}`);
      lastWasLength = true;
    } else {
      if (color) throw new CssValueError(text, value.offset, "one color per shadow");
      color = readCssColor(text, value);
      lastWasLength = false;
    }
  }
  const at = group[group.length - 1].offset;
  if (!lengths || lengths.length < 2)
    throw new CssValueError(text, at, `a shadow's ${form.lengths} lengths`);
  if (!color) {
    throw new CssValueError(
      text,
      at,
      "an explicit shadow color: currentColor can't be resolved here (e.g. 0px 4px 8px rgba(0, 0, 0, 0.25))",
    );
  }
  const [x, y, blur = 0, spread = 0] = lengths;
  if (blur < 0)
    throw new CssValueError(
      text,
      group[0].offset,
      "a blur ≥ 0: CSS refuses a negative shadow blur",
    );
  return makeCssEffect({ kind: inset ? "innerShadow" : "dropShadow", x, y, blur, spread, color });
}

function parseShadowList(text: string, property: ShadowProperty): CssEffect[] {
  const values = parseCssComponentValues(text);
  if (isNone(values)) return [];
  if (!values.length) throw new CssValueError(text, 0, `a shadow, or none`);
  return splitCommaGroups(text, values, "a shadow").map((group) =>
    readShadow(text, group, property),
  );
}

type FilterProperty = "filter" | "backdropFilter";
const BLUR_KIND: Readonly<Record<FilterProperty, "layerBlur" | "backgroundBlur">> = {
  filter: "layerBlur",
  backdropFilter: "backgroundBlur",
};

/** A sequence of blur(<px>); Figma has no other filter, and a shadow has one spelling, boxShadow. */
function parseBlurList(text: string, property: FilterProperty): CssEffect[] {
  const values = parseCssComponentValues(text);
  if (isNone(values)) return [];
  if (!values.length) throw new CssValueError(text, 0, "blur(<px>), or none");
  return values.map((value) => {
    if (value.kind === "function" && value.name === "drop-shadow") {
      throw new CssValueError(
        text,
        value.offset,
        "blur(<px>): write a shadow in boxShadow, not drop-shadow()",
      );
    }
    if (value.kind !== "function" || value.name !== "blur") {
      throw new CssValueError(text, value.offset, "blur(<px>): Figma has no other filter function");
    }
    const [arg, extra] = value.args;
    const px = arg === undefined ? undefined : readPx(arg);
    if (px === undefined || extra !== undefined || px < 0) {
      throw new CssValueError(text, (arg ?? value).offset, "one px length ≥ 0 inside blur()");
    }
    return makeCssEffect({
      kind: BLUR_KIND[property],
      figmaRadius: px * FIGMA_BLUR_RADIUS_PER_CSS_BLUR,
    });
  });
}

type BagReaders = {
  readonly [K in keyof PrintedCssEffects]-?: (value: unknown, onText: boolean) => CssEffect[];
};

/** One CSS-text key of the bag, its refusal tagged with the key. */
const cssText =
  (key: keyof PrintedCssStringEffects, read: (text: string, onText: boolean) => CssEffect[]) =>
  (value: unknown, onText: boolean) =>
    CssValueError.inField(key, () => {
      if (typeof value !== "string") throw CssValueError.notText(value, `CSS ${key} text`);
      return read(value, onText);
    });

const BAG_READERS: BagReaders = {
  boxShadow: cssText("boxShadow", (text) => parseShadowList(text, "boxShadow")),
  textShadow: cssText("textShadow", (text, onText) => {
    if (!onText) {
      throw new CssValueError(
        text,
        0,
        "boxShadow: textShadow is a text's shadow, and this node is not a TEXT",
      );
    }
    return parseShadowList(text, "textShadow");
  }),
  filter: cssText("filter", (text) => parseBlurList(text, "filter")),
  backdropFilter: cssText("backdropFilter", (text) => parseBlurList(text, "backdropFilter")),
  glass: (value) => [
    makeCssEffect({ kind: "glass", ...readFields(value, "glass", GLASS_DEFAULTS, GLASS_RULES) }),
  ],
  noise: (value) => [makeCssEffect(readNoise(value))],
  texture: (value) => [
    makeCssEffect({
      kind: "texture",
      ...readFields(value, "texture", TEXTURE_DEFAULTS, TEXTURE_RULES),
    }),
  ],
  progressiveBlur: (value) => [
    makeCssEffect({
      kind: "progressiveLayerBlur",
      ...readFields(value, "progressiveBlur", PROGRESSIVE_BLUR_DEFAULTS, PROGRESSIVE_BLUR_RULES),
    }),
  ],
  progressiveBackgroundBlur: (value) => [
    makeCssEffect({
      kind: "progressiveBackgroundBlur",
      ...readFields(
        value,
        "progressiveBackgroundBlur",
        PROGRESSIVE_BLUR_DEFAULTS,
        PROGRESSIVE_BLUR_RULES,
      ),
    }),
  ],
};

/**
 * An effects bag as a read prints it, into one stack, top first. The stack follows the bag's key
 * order (CSS_EFFECTS_BAG_KEYS), which is also the order the read prints: the bag can't say how
 * effects of different properties interleave. A refusal carries the field it came from. A key
 * outside the bag is the caller's to refuse, where it can suggest the key meant; here it is ignored.
 */
export function parseCssEffectsBag(bag: unknown, on: { readonly text: boolean }): CssEffect[] {
  if (typeof bag !== "object" || bag === null || Array.isArray(bag)) {
    throw CssValueError.notText(bag, `an effects bag: { ${CSS_EFFECTS_BAG_KEYS.join(", ")} }`);
  }
  const given = bag as Record<string, unknown>;
  return CSS_EFFECTS_BAG_KEYS.flatMap((key) =>
    given[key] === undefined ? [] : BAG_READERS[key](given[key], on.text),
  );
}

// ---- from a snapshot (a read, or a native alias the plugin checked) ----

type SnapshotEffectType = SnapshotEffect["type"];
type SnapshotEffectReaders = {
  readonly [T in SnapshotEffectType]: (
    effect: Extract<SnapshotEffect, { type: T }>,
  ) => CssEffectValue;
};

const vector = (v: SnapshotVector) => ({ x: v.x, y: v.y });

function blurFromSnapshot(
  effect: SnapshotLayerBlurEffect | SnapshotBackgroundBlurEffect,
  uniform: "layerBlur" | "backgroundBlur",
  progressive: "progressiveLayerBlur" | "progressiveBackgroundBlur",
): CssEffectValue {
  if (effect.blurType !== "PROGRESSIVE") return { kind: uniform, figmaRadius: effect.radius };
  return {
    kind: progressive,
    startRadius: effect.startRadius,
    endRadius: effect.radius,
    startOffset: vector(effect.startOffset),
    endOffset: vector(effect.endOffset),
  };
}

// A field another noise type carries is one Figma ignores, so the read drops it and the print
// stays a combination a write takes.
function noiseFromSnapshot(effect: SnapshotNoiseEffect): CssNoiseValue {
  const type = CSS_NOISE_TYPE_BY_FIGMA[effect.noiseType];
  const variant: CssNoiseVariant =
    type === "duotone"
      ? {
          type,
          secondaryColor: effect.secondaryColor
            ? cssColorFromSnapshot(effect.secondaryColor)
            : parseCssColor(NOISE_DEFAULTS.secondaryColor),
        }
      : type === "multitone"
        ? { type, opacity: effect.opacity ?? NOISE_DEFAULTS.opacity }
        : { type };
  return {
    kind: "noise",
    color: cssColorFromSnapshot(effect.color),
    noiseSize: effect.noiseSize,
    density: effect.density,
    variant,
  };
}

const shadowFromSnapshot = (
  kind: "dropShadow" | "innerShadow",
  effect: Extract<SnapshotEffect, { type: "DROP_SHADOW" | "INNER_SHADOW" }>,
): CssEffectValue => ({
  kind,
  x: effect.offset.x,
  y: effect.offset.y,
  blur: effect.radius,
  spread: effect.spread ?? 0,
  color: cssColorFromSnapshot(effect.color),
});

const CSS_EFFECT_FROM_SNAPSHOT: SnapshotEffectReaders = {
  DROP_SHADOW: (effect) => shadowFromSnapshot("dropShadow", effect),
  INNER_SHADOW: (effect) => shadowFromSnapshot("innerShadow", effect),
  LAYER_BLUR: (effect) => blurFromSnapshot(effect, "layerBlur", "progressiveLayerBlur"),
  BACKGROUND_BLUR: (effect) =>
    blurFromSnapshot(effect, "backgroundBlur", "progressiveBackgroundBlur"),
  GLASS: ({ lightIntensity, lightAngle, refraction, depth, dispersion, radius }) => ({
    kind: "glass",
    lightIntensity,
    lightAngle,
    refraction,
    depth,
    dispersion,
    radius,
  }),
  NOISE: noiseFromSnapshot,
  TEXTURE: ({ noiseSize, radius, clipToShape }) => ({
    kind: "texture",
    noiseSize,
    radius,
    clipToShape,
  }),
};

function effectValueFromSnapshot(effect: SnapshotEffect): CssEffectValue {
  // The table pairs each type with its member's reader; indexing by a runtime type loses that.
  const read = CSS_EFFECT_FROM_SNAPSHOT[effect.type] as (effect: SnapshotEffect) => CssEffectValue;
  return read(effect);
}

/** What a node holds, for the read to print. It never refuses. */
export function cssEffectFromSnapshot(effect: SnapshotEffect): CssEffect {
  return makeCssEffect(effectValueFromSnapshot(effect));
}

/**
 * A Figma-native effect an author pasted, which the plugin has checked for keys and shapes but
 * not decoded: a noise still carries the fields its type ignores, so a stray one is refused here.
 * Every value meets the same rules a written effect does, and is branded only once it has.
 */
export function cssEffectFromNativeAlias(effect: SnapshotEffect): CssEffect {
  if (effect.type === "NOISE") refuseNativeNoiseCombination(effect);
  const value = effectValueFromSnapshot(effect);
  dispatchByKind(NATIVE_ALIAS_CHECKS, value);
  return makeCssEffect(value);
}

function refuseNativeNoiseCombination(effect: SnapshotNoiseEffect): void {
  const type = cssNoiseTypeFromFigma(effect.noiseType);
  if (!type)
    throw fieldError("noiseType", effect.noiseType, '"MONOTONE", "DUOTONE" or "MULTITONE"');
  const { noiseType } = effect;
  if (type !== "duotone" && effect.secondaryColor !== undefined)
    throw fieldError(
      "secondaryColor",
      effect.secondaryColor,
      `no secondaryColor on a ${noiseType} noise`,
    );
  if (type !== "multitone" && effect.opacity !== undefined)
    throw fieldError("opacity", effect.opacity, `no opacity on a ${noiseType} noise`);
  if (type === "duotone" && effect.secondaryColor === undefined)
    throw fieldError("secondaryColor", undefined, "the secondaryColor a DUOTONE noise needs");
  if (type === "multitone" && effect.opacity === undefined)
    throw fieldError("opacity", undefined, "the opacity a MULTITONE noise needs");
}

type FieldRules<T> = { readonly [K in keyof T]?: (value: unknown, field: string) => unknown };

/** Runs each rule on its field, a refusal naming the field as the native effect spells it. */
function checkFields<T extends object>(
  effect: T,
  rules: FieldRules<T>,
  nativeName: Partial<Record<keyof T, string>> = {},
): void {
  for (const key of Object.keys(rules) as (keyof T & string)[]) {
    rules[key]?.(effect[key], nativeName[key] ?? key);
  }
}

const SHADOW_RULES: FieldRules<CssShadowFields> = {
  x: number(ANY_NUMBER),
  y: number(ANY_NUMBER),
  blur: number(NON_NEGATIVE),
  spread: number(ANY_NUMBER),
};
const SHADOW_NATIVE_NAMES = { x: "offset.x", y: "offset.y", blur: "radius" } as const;
const UNIFORM_BLUR_RULES = { figmaRadius: number(NON_NEGATIVE) };
const UNIFORM_BLUR_NATIVE_NAMES = { figmaRadius: "radius" } as const;
const PROGRESSIVE_NATIVE_NAMES = { endRadius: "radius" } as const;

const NATIVE_ALIAS_CHECKS: KindHandlerTable<CssEffectValue, [], void> = {
  dropShadow: (effect) => checkFields(effect, SHADOW_RULES, SHADOW_NATIVE_NAMES),
  innerShadow: (effect) => checkFields(effect, SHADOW_RULES, SHADOW_NATIVE_NAMES),
  layerBlur: (effect) => checkFields(effect, UNIFORM_BLUR_RULES, UNIFORM_BLUR_NATIVE_NAMES),
  backgroundBlur: (effect) => checkFields(effect, UNIFORM_BLUR_RULES, UNIFORM_BLUR_NATIVE_NAMES),
  glass: (effect) => checkFields(effect, GLASS_RULES),
  noise: (effect) => {
    checkFields(effect, NOISE_NUMBER_RULES);
    if (effect.variant.type === "multitone") NOISE_OPACITY(effect.variant.opacity, "opacity");
  },
  texture: (effect) => checkFields(effect, TEXTURE_RULES),
  progressiveLayerBlur: (effect) =>
    checkFields(effect, PROGRESSIVE_BLUR_RULES, PROGRESSIVE_NATIVE_NAMES),
  progressiveBackgroundBlur: (effect) =>
    checkFields(effect, PROGRESSIVE_BLUR_RULES, PROGRESSIVE_NATIVE_NAMES),
};

// ---- print ----

const px = (n: number) => `${formatCssNumber(n)}px`;
// Figma stores effect fields as float32, so a written 0.08 reads back 0.07999999821186066. A
// beyond-CSS number prints at alpha's precision, which keeps every value an author would type.
const num = (n: number) => roundCssNumber(n, 3);
const printedVector = (v: { readonly x: number; readonly y: number }) => ({
  x: num(v.x),
  y: num(v.y),
});

function printShadow(
  effect: CssDropShadowValue | CssInnerShadowValue,
  withSpread: boolean,
): string {
  const inset = effect.kind === "innerShadow" ? "inset " : "";
  const spread =
    withSpread && formatCssNumber(effect.spread) !== "0" ? ` ${px(effect.spread)}` : "";
  return `${inset}${px(effect.x)} ${px(effect.y)} ${px(effect.blur)}${spread} ${printCssColor(effect.color)}`;
}

const printBlur = (figmaRadius: number) =>
  `blur(${px(figmaRadius / FIGMA_BLUR_RADIUS_PER_CSS_BLUR)})`;

const printProgressive = (effect: PrintedCssProgressiveBlur): PrintedCssProgressiveBlur => ({
  startRadius: num(effect.startRadius),
  endRadius: num(effect.endRadius),
  startOffset: printedVector(effect.startOffset),
  endOffset: printedVector(effect.endOffset),
});

function printNoise(effect: CssNoiseValue): PrintedCssNoise {
  const base = {
    color: printCssColor(effect.color),
    noiseSize: num(effect.noiseSize),
    density: num(effect.density),
  };
  const { variant } = effect;
  if (variant.type === "duotone")
    return { type: "duotone", ...base, secondaryColor: printCssColor(variant.secondaryColor) };
  if (variant.type === "multitone")
    return { type: "multitone", ...base, opacity: num(variant.opacity) };
  return { type: "monotone", ...base };
}

/** Where one effect lands in the printed bag. A stack's later same-key effects append (CSS lists) or lose (objects). */
type PrintSink = {
  list(key: keyof PrintedCssStringEffects, text: string): void;
  object<K extends keyof PrintedCssBeyondEffects>(
    key: K,
    value: NonNullable<PrintedCssBeyondEffects[K]>,
  ): void;
};

const CSS_EFFECT_PRINTERS: KindHandlerTable<CssEffect, [PrintSink, boolean], void> = {
  // Figma draws no spread on text, so a text's drop shadow prints the three lengths text-shadow has.
  dropShadow: (effect, sink, onText) =>
    onText
      ? sink.list("textShadow", printShadow(effect, false))
      : sink.list("boxShadow", printShadow(effect, true)),
  // text-shadow has no inset, so a text's inner shadow prints in boxShadow, which a write takes back.
  innerShadow: (effect, sink) => sink.list("boxShadow", printShadow(effect, true)),
  // A zero blur draws nothing, so it prints nothing rather than a dead blur(0px).
  layerBlur: ({ figmaRadius }, sink) => {
    if (figmaRadius > 0) sink.list("filter", printBlur(figmaRadius));
  },
  backgroundBlur: ({ figmaRadius }, sink) => {
    if (figmaRadius > 0) sink.list("backdropFilter", printBlur(figmaRadius));
  },
  glass: (effect, sink) =>
    sink.object("glass", {
      lightIntensity: num(effect.lightIntensity),
      lightAngle: num(effect.lightAngle),
      refraction: num(effect.refraction),
      depth: num(effect.depth),
      dispersion: num(effect.dispersion),
      radius: num(effect.radius),
    }),
  noise: (effect, sink) => sink.object("noise", printNoise(effect)),
  texture: ({ noiseSize, radius, clipToShape }, sink) =>
    sink.object("texture", { noiseSize: num(noiseSize), radius: num(radius), clipToShape }),
  progressiveLayerBlur: (effect, sink) => sink.object("progressiveBlur", printProgressive(effect)),
  progressiveBackgroundBlur: (effect, sink) =>
    sink.object("progressiveBackgroundBlur", printProgressive(effect)),
};

const LIST_SEPARATOR: Readonly<Record<keyof PrintedCssStringEffects, string>> = {
  boxShadow: ", ",
  textShadow: ", ",
  filter: " ",
  backdropFilter: " ",
};

/**
 * A stack, top first, as the read spells it. Shadows keep their order within a property; the bag
 * can't say how properties interleave, and each beyond-CSS object prints the topmost of its kind.
 * Shadow blend modes and showShadowBehindNode have no CSS spelling and are not printed.
 */
export function printCssEffectStack(
  effects: readonly CssEffect[],
  on: { readonly text: boolean },
): PrintedCssEffects {
  const lists: Partial<Record<keyof PrintedCssStringEffects, string[]>> = {};
  const objects: PrintedCssBeyondEffects = {};
  const sink: PrintSink = {
    list: (key, text) => (lists[key] ??= []).push(text),
    object: (key, value) => {
      objects[key] ??= value;
    },
  };
  for (const effect of effects) dispatchByKind(CSS_EFFECT_PRINTERS, effect, sink, on.text);
  const printed: PrintedCssEffects = {};
  for (const key of CSS_EFFECTS_BAG_KEYS) {
    if (key in LIST_SEPARATOR) {
      const list = lists[key as keyof PrintedCssStringEffects];
      if (list)
        printed[key as keyof PrintedCssStringEffects] = list.join(
          LIST_SEPARATOR[key as keyof PrintedCssStringEffects],
        );
    } else {
      const object = objects[key as keyof PrintedCssBeyondEffects];
      if (object) Object.assign(printed, { [key]: object });
    }
  }
  return printed;
}
