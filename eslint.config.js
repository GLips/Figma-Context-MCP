import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";
import prettier from "eslint-config-prettier";
import globals from "globals";

// Every local listener is created and bound in src/utils/local-listener.ts, which refuses browser
// requests by policy. A listener opened anywhere else would skip that, so these bans enforce it.
const SERVER_MODULES = ["http", "https", "http2", "net"].flatMap((m) => [m, `node:${m}`]);
const SERVER_MODULE_PATTERN = "/^(node:)?(http|https|http2|net)$|^ws$/";
const CORE_INTERNAL_IMPORT = {
  name: "@framelink/core/internal",
  message:
    "Production code must use `simplify` from @framelink/core. The internal walk seam is test-only — see core/src/internal.ts.",
};
const LOCAL_LISTENER_MESSAGE =
  "Open local listeners through src/utils/local-listener.ts, which refuses browser requests.";
// Every error the plugin throws is an FlcmError carrying a kind, and code decides by that kind,
// never by message text: a reworded sentence must not change who gets blamed. The `.message` ban
// can't tell an Error from a wire frame or warning record, so those few reads carry a disable.
const FLCM_ERROR_MESSAGE =
  "Throw an FlcmError with a kind (plugin/src/preamble/flcm-error.ts), and branch on `kind`, never on message text. Quote a foreign failure with describeFailure.";
// The plugin keeps its own toolchain (typecheck, node:test, the build's zod guard), so the general
// rule sets skip it (their `ignores`); its sources get the FlcmError rule and the repo-wide import ban.
const PLUGIN_SOURCES = "plugin/src/**/*.ts";

// CSS values are read and printed only by the codecs in core/src/css-values. These bans are a speed
// bump, not proof: the guarantee is that writers take branded codec output. They target what
// CSS-value parsing looks like (a unit after a number in a regex, a CSS function name, parseFloat),
// never generic punctuation, which component ids and variant names split on too.
const CSS_VALUE_PARSE_MESSAGE =
  "Read CSS values through the codecs in core/src/css-values (e.g. parseCssPxLength from @framelink/core), not by hand.";
const CSS_VALUE_ASSERTION_MESSAGE =
  "Only a css-values codec makes a codec type. Parse the value instead of asserting it into one.";
const CSS_VALUE_PRIVATE_IMPORT_MESSAGE =
  "The CSS-value modules are private to core/src/css-values (their lexer and brand constructors above all); import its index, or the codecs @framelink/core exports.";
const CSS_UNIT = "px|deg|grad|rad|turn|r?em|fr|%";
const CSS_FUNCTION = "rgba?|hsla?|hwb|okl(ab|ch)|blur|drop-shadow|(linear|radial|conic)-gradient";
const CSS_VALUE_PARSE_BANS = [
  // A unit straight after a number pattern: `\dpx`, `)px`, `[\d.]+deg`. A bare "rad" (radius) is fine.
  `Literal[regex.pattern=/(\\)|\\]|[+*?}]|\\\\d)(${CSS_UNIT})(?![a-z])/i]`,
  // A function name before an escaped paren, optionally quantified: `rgb\(`, `rgba?\(`, `gradient\(`.
  `Literal[regex.pattern=/(${CSS_FUNCTION}|gradient)[?*+]?\\\\\\(/i]`,
  "CallExpression[callee.name=/^parse(Float|Int)$/]",
  "CallExpression[callee.object.name='Number'][callee.property.name=/^parse(Float|Int)$/]",
  `CallExpression[callee.property.name=/^(split|startsWith|endsWith|indexOf|lastIndexOf|includes|replace|replaceAll)$/] > Literal[value=/^(${CSS_UNIT})$|^(${CSS_FUNCTION})\\(?$/i]`,
].map((selector) => ({ selector, message: CSS_VALUE_PARSE_MESSAGE }));
// The codec types: every Css-prefixed export, plus the branded ones named otherwise.
const CODEC_TYPE = "/^(Css[A-Z]\\w*|ResolvedCssPaint|GradientHandleGeometry|KindHandlerTable)$/";
// A codec type is asserted anywhere inside the target type too: `as CssBox[]`, `as Extract<Css…>`,
// and through a namespace (`as core.CssBox`). Importing one under another name is banned, so a
// rename cannot hide it from these selectors. KindHandlerTable is here because an asserted table
// skips the exhaustiveness it exists for.
const CSS_VALUE_ASSERTION_BANS = [
  ...[
    ":matches(TSAsExpression, TSTypeAssertion) > .typeAnnotation :matches(TSTypeReference[typeName.name=CODEC], TSTypeReference[typeName.right.name=CODEC])",
    ":matches(TSAsExpression, TSTypeAssertion) > :matches(TSTypeReference[typeName.name=CODEC], TSTypeReference[typeName.right.name=CODEC]).typeAnnotation",
    "ImportSpecifier[imported.name=CODEC][local.name!=CODEC]",
  ].map((selector) => ({
    selector: selector.replaceAll("CODEC", CODEC_TYPE),
    message: CSS_VALUE_ASSERTION_MESSAGE,
  })),
];
const CSS_VALUE_PRIVATE_IMPORTS = [
  // A regex, not a gitignore group: a group never matches a specifier that climbs with "../".
  // Every module but the index: each codec exports a typed brand constructor (makeCssColor, …).
  {
    regex: "(^|/)css-values/(?!index(\\.js)?$)[^/]+$",
    message: CSS_VALUE_PRIVATE_IMPORT_MESSAGE,
  },
];
// path.ts reads SVG path data, whose numbers and commands look like CSS to these bans but are not.
const CSS_VALUE_PARSE_ALLOWLIST = ["plugin/src/preamble/path.ts"];

// The page the person is viewing moves whenever they click another page, so code that reads it to
// decide where to work lands on, or looks at, the wrong page. Only these two modules name their view.
const PERSON_VIEW_ALLOWLIST = ["plugin/src/person-view.ts", "plugin/src/preamble/working-page.ts"];
const PERSON_VIEW_MESSAGE =
  "This is the page the person is viewing, not where a session works. Use the session's working page (workingPage() in the preamble, session.workingPage in the plugin host); if you really mean the person's view, go through working-page.ts (preamble) or person-view.ts (host).";
// sceneFigma is the preamble's figma under its own name (scene-access.ts), imported as figma; the
// syntax ban below refuses any other alias, which this rule couldn't see through.
const PERSON_VIEW_BANS = ["figma", "sceneFigma"].flatMap((object) =>
  ["currentPage", "setCurrentPageAsync"].map((property) => ({
    object,
    property,
    message: PERSON_VIEW_MESSAGE,
  })),
);

// Each block below states its whole no-restricted-syntax list: in flat config a later block's list
// replaces an earlier one's for the same file, so a ban not spread in here silently drops.
const LOCAL_LISTENER_SYNTAX_BANS = [
  // Named-import bans can't see `http.createServer` or `new ws.WebSocketServer`, so a server
  // module may only be imported by name.
  ...["ImportNamespaceSpecifier", "ImportDefaultSpecifier"].map((specifier) => ({
    selector: `ImportDeclaration[importKind!='type'][source.value=${SERVER_MODULE_PATTERN}] > ${specifier}`,
    message: LOCAL_LISTENER_MESSAGE,
  })),
  {
    selector: `ImportExpression[source.value=${SERVER_MODULE_PATTERN}]`,
    message: LOCAL_LISTENER_MESSAGE,
  },
  {
    selector: "MemberExpression[object.name='WebSocket'][property.name='Server']",
    message: LOCAL_LISTENER_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='listen']",
    message: LOCAL_LISTENER_MESSAGE,
  },
];
const SCENE_FIGMA_ALIAS_BAN = {
  selector: "ImportSpecifier[imported.name='sceneFigma'][local.name!='figma']",
  message:
    "Import sceneFigma as figma, so the person-view lint rule (PERSON_VIEW_BANS) sees its reads.",
};
const FLCM_ERROR_SYNTAX_BANS = [
  {
    selector: "NewExpression[callee.name=/^(Error|TypeError|RangeError|SyntaxError)$/]",
    message: FLCM_ERROR_MESSAGE,
  },
  {
    selector: "CallExpression[callee.name=/^(Error|TypeError|RangeError|SyntaxError)$/]",
    message: FLCM_ERROR_MESSAGE,
  },
  { selector: "MemberExpression[property.name='message']", message: FLCM_ERROR_MESSAGE },
];

export default [
  { ...js.configs.recommended, ignores: ["plugin/**"] },
  {
    files: ["**/*.ts", "**/*.tsx"],
    ignores: ["plugin/**"],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
      },
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      "no-undef": "off", // TypeScript handles this; no-undef doesn't understand TS types like NodeJS
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: prettier.rules,
  },
  {
    // The core's internal walk seam is test-only; the test block below re-permits it.
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [CORE_INTERNAL_IMPORT], patterns: CSS_VALUE_PRIVATE_IMPORTS },
      ],
    },
  },
  {
    // The shipped server only. Scripts run their own throwaway listeners. This block's
    // no-restricted-imports replaces the one above rather than merging, hence the repeat.
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            CORE_INTERNAL_IMPORT,
            ...SERVER_MODULES.map((name) => ({
              name,
              importNames: ["createServer", "createSecureServer", "Server"],
              allowTypeImports: true,
              message: LOCAL_LISTENER_MESSAGE,
            })),
            {
              name: "ws",
              importNames: ["WebSocketServer", "Server"],
              allowTypeImports: true,
              message: LOCAL_LISTENER_MESSAGE,
            },
            {
              name: "@modelcontextprotocol/sdk/server/express.js",
              message: LOCAL_LISTENER_MESSAGE,
            },
          ],
          patterns: CSS_VALUE_PRIVATE_IMPORTS,
        },
      ],
      "no-restricted-syntax": ["error", ...LOCAL_LISTENER_SYNTAX_BANS, ...CSS_VALUE_ASSERTION_BANS],
    },
  },
  {
    // The REST adapters decode Figma's wire into snapshots, the one place outside core a CSS
    // string could be tempted to be read.
    files: ["src/adapters/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...LOCAL_LISTENER_SYNTAX_BANS,
        ...CSS_VALUE_ASSERTION_BANS,
        ...CSS_VALUE_PARSE_BANS,
      ],
    },
  },
  {
    // The boundary itself: the one place a listener may be created and bound.
    files: ["src/utils/local-listener.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [CORE_INTERNAL_IMPORT], patterns: CSS_VALUE_PRIVATE_IMPORTS },
      ],
      "no-restricted-syntax": ["error", ...CSS_VALUE_ASSERTION_BANS],
    },
  },
  {
    files: ["core/src/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...CSS_VALUE_ASSERTION_BANS, ...CSS_VALUE_PARSE_BANS],
    },
  },
  {
    // The codecs themselves. Their conversions over a union are KindHandlerTables, which fail to
    // compile when a member is missing; a switch on kind would not.
    files: ["core/src/css-values/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "SwitchStatement[discriminant.property.name='kind']",
          message:
            "Convert a CSS-value union with a KindHandlerTable (css-values/handler-table.ts).",
        },
      ],
    },
  },
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "**/tests/**/*.ts"],
    languageOptions: {
      globals: {
        ...globals.jest, // vitest globals are the same names
      },
    },
    rules: {
      "no-restricted-imports": "off",
      "no-restricted-syntax": "off",
    },
  },
  {
    files: [PLUGIN_SOURCES],
    languageOptions: {
      parser: tsparser,
      parserOptions: { ecmaVersion: 2022, sourceType: "module" },
    },
    rules: {
      "no-restricted-syntax": [
        "error",
        ...FLCM_ERROR_SYNTAX_BANS,
        ...CSS_VALUE_ASSERTION_BANS,
        ...CSS_VALUE_PARSE_BANS,
        SCENE_FIGMA_ALIAS_BAN,
      ],
    },
  },
  {
    files: [PLUGIN_SOURCES],
    ignores: PERSON_VIEW_ALLOWLIST,
    rules: { "no-restricted-properties": ["error", ...PERSON_VIEW_BANS] },
  },
  {
    // The one module that reads a failure's text and builds the error type itself.
    files: ["plugin/src/preamble/flcm-error.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...CSS_VALUE_ASSERTION_BANS,
        ...CSS_VALUE_PARSE_BANS,
        SCENE_FIGMA_ALIAS_BAN,
      ],
    },
  },
  {
    files: CSS_VALUE_PARSE_ALLOWLIST,
    rules: {
      "no-restricted-syntax": [
        "error",
        ...FLCM_ERROR_SYNTAX_BANS,
        ...CSS_VALUE_ASSERTION_BANS,
        SCENE_FIGMA_ALIAS_BAN,
      ],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
  {
    // Of the plugin, only its non-test sources are linted (see PLUGIN_SOURCES). The general rules
    // would flag deliberate patterns there (e.g. code.ts's `any` on Figma's SceneNode union).
    // .agent_cache (cloned reference repos) and .scratch (local probes) are never ours — eslint
    // walks them regardless of .gitignore, so someone else's lint errors would fail `pnpm validate`.
    ignores: [
      "**/dist/**",
      "node_modules/**",
      "plugin/*",
      "!plugin/src",
      "plugin/src/**/*.test.ts",
      "plugin/src/**/*.live.ts",
      "plugin/src/**/test-support/**",
      ".agent_cache/**",
      ".claude/**",
      ".scratch/**",
    ],
  },
];
