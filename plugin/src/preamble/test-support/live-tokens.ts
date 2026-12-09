/*!
 * SPDX-License-Identifier: LicenseRef-Framelink-Commercial
 * See licensing/LICENSE-Framelink-Commercial.md in the distribution root.
 */
// Local variables and styles a live test sets up through Figma's own API, as a designer would have
// made them. The live runner removes every collection and style a test adds once it ends.
// Negative space: library (remote) tokens can't be made from a plugin, so no live test has one.

type VariableValueSpec = VariableValue | { alias: string };

export interface LiveVariableSpec {
  name: string;
  type: VariableResolvedDataType;
  /** Keyed by mode name; a mode left out takes the first mode's value. */
  values: Record<string, VariableValueSpec>;
  scopes?: VariableScope[];
}

/**
 * One local collection with its modes and variables, aliases resolved by variable name (made in the
 * same call or earlier). Returns the variables by name, so a test can bind by id.
 */
export async function createLiveVariables({ collection: name = "Tokens", modes = ["Default"], variables }: {
  collection?: string;
  modes?: string[];
  variables: LiveVariableSpec[];
}): Promise<Record<string, Variable>> {
  const collection = figma.variables.createVariableCollection(name);
  collection.renameMode(collection.defaultModeId, modes[0]);
  const modeIds = [collection.defaultModeId, ...modes.slice(1).map((mode) => collection.addMode(mode))];
  const byName: Record<string, Variable> = {};
  const local = await figma.variables.getLocalVariablesAsync();
  for (const spec of variables) {
    const variable = figma.variables.createVariable(spec.name, collection, spec.type);
    modes.forEach((mode, index) => {
      const raw = spec.values[mode] ?? spec.values[modes[0]];
      if (raw === undefined) return;
      if (typeof raw === "object" && raw !== null && "alias" in raw) {
        const target = byName[raw.alias] ?? local.find((candidate) => candidate.name === raw.alias);
        if (!target) throw new Error(`createLiveVariables: no variable named "${raw.alias}" to alias`);
        variable.setValueForMode(modeIds[index], figma.variables.createVariableAlias(target));
      } else variable.setValueForMode(modeIds[index], raw);
    });
    if (spec.scopes) variable.scopes = spec.scopes;
    byName[spec.name] = variable;
  }
  return byName;
}

export type LiveStyleSpec =
  | { type: "PAINT"; name?: string; paints: Paint[] }
  | { type: "EFFECT"; name?: string; effects: Effect[] }
  | ({ type: "TEXT"; name?: string; fontName: FontName } & Partial<Pick<TextStyle, "fontSize" | "lineHeight" | "letterSpacing" | "paragraphSpacing" | "paragraphIndent" | "listSpacing" | "textCase" | "textDecoration">>);

/** One local style. Its `id` is what a node's *StyleId reads. */
export async function createLiveStyle(spec: LiveStyleSpec): Promise<BaseStyle> {
  if (spec.type === "PAINT") {
    const style = figma.createPaintStyle();
    style.paints = spec.paints;
    if (spec.name) style.name = spec.name;
    return style;
  }
  if (spec.type === "EFFECT") {
    const style = figma.createEffectStyle();
    style.effects = spec.effects;
    if (spec.name) style.name = spec.name;
    return style;
  }
  const { type: _type, name, ...fields } = spec;
  await figma.loadFontAsync(fields.fontName);
  const style = figma.createTextStyle();
  Object.assign(style, fields);
  if (name) style.name = name;
  return style;
}

/**
 * The part of a `flcm.designTokens()` listing a test made: the named collections with their variables,
 * and the named styles. The file a live run is in holds the person's own tokens, which a test must
 * neither assert on nor paste back.
 */
export function ownDesignTokens<T extends { collections: { name: string }[]; variables: { collection: string }[]; styles: { reference: unknown }[] }>(
  listing: T,
  own: { collections?: string[]; styles?: string[] },
): Pick<T, "collections" | "variables" | "styles"> {
  const collections = new Set(own.collections ?? []);
  const styles = new Set(own.styles ?? []);
  return {
    collections: listing.collections.filter((c) => collections.has(c.name)),
    variables: listing.variables.filter((v) => collections.has(v.collection)),
    styles: listing.styles.filter((s) => {
      const ref = (s.reference as { style: string | { name: string } }).style;
      return styles.has(typeof ref === "string" ? ref : ref.name);
    }),
  } as Pick<T, "collections" | "variables" | "styles">;
}
