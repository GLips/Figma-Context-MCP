import type { BlurEffect, Effect, Paint } from "@figma/rest-api-spec";
import type {
  SnapshotBlurShape,
  SnapshotEffect,
  SnapshotPaint,
  SnapshotTokenRef,
} from "@framelink/core/snapshot";

/**
 * REST paint/effect decode — the wire-shape half of the adapter, split out so
 * both the node adapter (`node-to-snapshot`) and the text adapter
 * (`text`) can share it without an import cycle.
 */

/**
 * Told about each value the decode drops because it can't read it (a paint, effect or grid template
 * newer than this decoder). REST input never fails a read, so a drop is reported, not thrown.
 */
export type RestDropReporter = (message: string) => void;

export const ignoreRestDrops: RestDropReporter = () => {};

export interface RestVariableAlias {
  id: string;
}

/** REST variable refs carry the id only — naming a variable needs an Enterprise-only endpoint. */
export function restVariableRef(
  alias: RestVariableAlias | undefined,
): SnapshotTokenRef | undefined {
  return alias?.id ? { id: alias.id } : undefined;
}

/** Decode a paint list, dropping any the boundary can't decode (see decodePaint). */
export function decodePaints(paints: Paint[], onDrop: RestDropReporter): SnapshotPaint[] {
  const decoded: SnapshotPaint[] = [];
  for (const paint of paints) {
    const p = decodePaint(paint, onDrop);
    if (p) decoded.push(p);
  }
  return decoded;
}

/**
 * Decode a REST `Paint` into a `SnapshotPaint`. Solid/pattern map ~1:1; the
 * image ref is uniformized (`imageRef`/`imageTransform` → `ref`/`crop`) and the
 * gradient is normalized to `{stops, handles}` so the core's gradient math works
 * off handle vectors without knowing the wire encoding.
 *
 * Returns undefined for a paint whose `type` is outside the REST union — a live
 * API shipping a paint kind newer than the pinned spec. This is a system
 * boundary, so we log-and-drop (as the pre-carve `parsePaint` did) rather than
 * let an undecodable paint reach the core and crash a downstream `isVisible`.
 */
export function decodePaint(paint: Paint, onDrop: RestDropReporter): SnapshotPaint | undefined {
  switch (paint.type) {
    case "IMAGE":
      return {
        type: "IMAGE",
        // imageRef comes back null for assets living in another file; normalize
        // to undefined so the core simply omits the ref (see parsePaint).
        ref: paint.imageRef ?? undefined,
        gifRef: paint.gifRef,
        scaleMode: paint.scaleMode as "FILL" | "FIT" | "TILE" | "STRETCH",
        scalingFactor: paint.scalingFactor,
        crop: paint.imageTransform,
        opacity: paint.opacity,
        blendMode: paint.blendMode,
        rotation: paint.rotation,
        filters: paint.filters,
        visible: paint.visible,
      };
    case "PATTERN":
      return {
        type: "PATTERN",
        sourceNodeId: paint.sourceNodeId,
        scalingFactor: paint.scalingFactor,
        horizontalAlignment: paint.horizontalAlignment,
        verticalAlignment: paint.verticalAlignment,
        visible: paint.visible,
      };
    case "GRADIENT_LINEAR":
    case "GRADIENT_RADIAL":
    case "GRADIENT_ANGULAR":
    case "GRADIENT_DIAMOND":
      return {
        type: paint.type,
        stops: paint.gradientStops.map((stop) => ({ position: stop.position, color: stop.color })),
        handles: paint.gradientHandlePositions,
        opacity: paint.opacity,
        blendMode: paint.blendMode,
        visible: paint.visible,
      };
    case "SOLID":
      return {
        type: "SOLID",
        color: paint.color,
        // Gradient-stop variables are out of scope: a stop reads as its literal color.
        colorVariable: restVariableRef(paint.boundVariables?.color),
        opacity: paint.opacity,
        blendMode: paint.blendMode,
        visible: paint.visible,
      };
    default:
      onDrop(`Dropping a paint of unknown type: ${(paint as { type: string }).type}`);
      return undefined;
  }
}

function decodeBlur(effect: BlurEffect): SnapshotBlurShape {
  const { visible, radius } = effect;
  if (effect.blurType !== "PROGRESSIVE") return { visible, radius };
  return {
    visible,
    blurType: "PROGRESSIVE",
    radius,
    startRadius: effect.startRadius,
    startOffset: effect.startOffset,
    endOffset: effect.endOffset,
  };
}

/** Decode an effect list, dropping any the boundary can't decode (see decodeEffect). */
export function decodeEffects(effects: Effect[], onDrop: RestDropReporter): SnapshotEffect[] {
  const decoded: SnapshotEffect[] = [];
  for (const effect of effects) {
    const e = decodeEffect(effect, onDrop);
    if (e) decoded.push(e);
  }
  return decoded;
}

/**
 * Decode a REST `Effect` into a `SnapshotEffect`, field by field per type. An inner shadow's
 * `type` is optional in the spec, so an untyped effect that carries an offset is one. A type the
 * pinned spec doesn't know (GLASS, which REST doesn't type) is reported and dropped, as for paints.
 */
export function decodeEffect(effect: Effect, onDrop: RestDropReporter): SnapshotEffect | undefined {
  if (
    effect.type === undefined ||
    effect.type === "INNER_SHADOW" ||
    effect.type === "DROP_SHADOW"
  ) {
    return {
      type: effect.type ?? "INNER_SHADOW",
      visible: effect.visible,
      color: effect.color,
      offset: effect.offset,
      radius: effect.radius,
      spread: effect.spread,
    };
  }
  switch (effect.type) {
    case "LAYER_BLUR":
      return { type: "LAYER_BLUR", ...decodeBlur(effect) };
    case "BACKGROUND_BLUR":
      return { type: "BACKGROUND_BLUR", ...decodeBlur(effect) };
    case "TEXTURE":
      return {
        type: "TEXTURE",
        visible: effect.visible,
        noiseSize: effect.noiseSize,
        radius: effect.radius,
        clipToShape: effect.clipToShape,
      };
    case "NOISE":
      return {
        type: "NOISE",
        visible: effect.visible,
        noiseType: effect.noiseType,
        color: effect.color,
        noiseSize: effect.noiseSize,
        density: effect.density,
        ...(effect.noiseType === "DUOTONE" ? { secondaryColor: effect.secondaryColor } : {}),
        ...(effect.noiseType === "MULTITONE" ? { opacity: effect.opacity } : {}),
      };
    default:
      onDrop(`Dropping an effect of unknown type: ${(effect as { type: string }).type}`);
      return undefined;
  }
}
