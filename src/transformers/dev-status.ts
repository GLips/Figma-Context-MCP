import type { DevStatusTrait } from "@figma/rest-api-spec";

/** Raw Dev Mode status as returned by the Figma REST API (`devStatus` on frames/sections). */
export type RawDevStatus = NonNullable<DevStatusTrait["devStatus"]>;

export interface SimplifiedDevStatus {
  // `NONE` is dropped during simplification, so only meaningful statuses survive.
  type: "READY_FOR_DEV" | "COMPLETED";
  // Optional designer note explaining what changed or what to watch for.
  description?: string;
}

export function isDevStatus(val: unknown): val is RawDevStatus {
  return (
    typeof val === "object" &&
    val !== null &&
    "type" in val &&
    typeof (val as { type: unknown }).type === "string"
  );
}

/**
 * Simplify a node's Dev Mode status. Returns `undefined` for `NONE` (or any
 * status the API may add later that we don't recognize) so unmarked nodes
 * carry no field at all, and drops a missing or blank designer note.
 */
export function simplifyDevStatus(devStatus: RawDevStatus): SimplifiedDevStatus | undefined {
  if (devStatus.type !== "READY_FOR_DEV" && devStatus.type !== "COMPLETED") return undefined;

  const simplified: SimplifiedDevStatus = { type: devStatus.type };
  if (typeof devStatus.description === "string" && devStatus.description.trim() !== "") {
    simplified.description = devStatus.description;
  }
  return simplified;
}
