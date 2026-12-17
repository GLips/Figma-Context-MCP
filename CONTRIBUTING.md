# Contributing to Framelink MCP for Figma

Thank you for your interest in improving the Framelink MCP for Figma! This guide explains how we take contributions and how to run the server locally.

## Philosophy

### Unix Philosophy for Tools

This project adheres to the Unix philosophy: tools should have one job and few arguments. We keep our tools as simple as possible to avoid confusing LLMs during calling. Configurable options that are more project-level (i.e., unlikely to change between requests for Figma data) are best set as command line arguments rather than being exposed as tool parameters.

### MCP Server Scope

The MCP server does two jobs: **ingesting designs for AI consumption** (the read path) and **executing authored design edits** through the Framelink Figma plugin (the write path, "code mode"). Additional features are best handled externally by other specialized tools. Examples of features that would be out of scope include:

- Image conversion, cropping, or other image manipulation
- Syncing design data to CMSes or databases
- Code generation or framework-specific output
- Third-party integrations unrelated to reading or editing designs

This focused approach ensures:

- Clear boundaries and responsibilities
- Better maintainability
- Easier testing and debugging
- More reliable integration with AI tools

## How We Take Contributions

We welcome bug reports, feature requests and proposals. We don't merge code from outside the core team: when we accept an idea, we implement it ourselves and credit whoever reported or proposed it in the release notes.

We work this way for two reasons. The server runs on your machine holding your Figma token, so we want to have written and reviewed every line it runs. And building each change ourselves keeps the codebase coherent as it grows.

### Opening an Issue

1. Search existing issues first, and add to one that already covers your case.
2. For a bug, include what you ran, what you expected, what happened, the server version, and a Figma file or node that reproduces it if you can share one.
3. For a feature, describe the problem it solves and how you'd use it. Check that it fits the scope described under Philosophy.

### Pull Requests

A pull request is welcome as a concrete proposal, since code is often the clearest way to show a bug or an idea. We won't merge it. We'll read it, and once we've addressed the issue we'll close it with thanks.

## Getting Started

Running the server locally is useful for reproducing a bug or trying an idea before you write it up.

### Prerequisites

- Node.js 20.20.0 or higher (`.nvmrc` pins the version CI uses)
- pnpm (recommended package manager)
- A Figma API access token ([how to create one](https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens))

### Development Setup

1. **Clone the repository:**

   ```bash
   git clone https://github.com/GLips/Figma-Context-MCP.git
   cd Figma-Context-MCP
   ```

2. **Install dependencies:**

   ```bash
   pnpm install
   ```

3. **Set up environment variables:**
   Create a `.env` file in the root directory:

   ```
   FIGMA_API_KEY=your_figma_api_key_here
   ```

4. **Build the project:**

   ```bash
   pnpm build
   ```

5. **Run tests:**

   ```bash
   pnpm test
   ```

6. **Start development server:**

   ```bash
   pnpm dev
   ```

7. **Test locally:**

   `pnpm dev` will start a local server you can connect to via Streamable HTTP. To connect to it, you can add the following configuration to your MCP JSON config file. Note, some MCP clients use a different format. [See the Framelink docs](https://www.framelink.ai/docs/quickstart#configure-ide) for more information on specific clients.

   ```bash
   "mcpServers": {
      "Framelink MCP for Figma - Local StreamableHTTP": {
         "url": "http://localhost:3333/mcp"
      },
   }
   ```

### Development Commands

- `pnpm dev` - Start development server with watch mode
- `pnpm build` - Build the project
- `pnpm type-check` - Run TypeScript type checking
- `pnpm test` - Run tests
- `pnpm lint` - Run ESLint
- `pnpm validate` - Run everything CI runs (tests for every member, type checks, lint, formatting, license headers, docs drift)
- `pnpm format` - Format code with Prettier
- `pnpm inspect` - Run MCP inspector for debugging

## Project Structure

A pnpm workspace. `src/` is the shipped npm package; `core/` and `plugin/` are private members
bundled into `dist` by the root build. Dependencies point one way — both members are consumed by
`src/`, `plugin/` consumes `core/`, and `core/` depends on nothing. `tools/payload-lab/` is a third,
dev-only member for inspecting read payloads; it is never bundled.

```
src/                    # figma-developer-mcp — the published package
├── bin.ts              # CLI entry: dispatches a subcommand or starts the server
├── config.ts           # Configuration management
├── index.ts            # Library entry (the npm surface)
├── server.ts           # MCP server startup (stdio or HTTP)
├── commands/           # CLI subcommands: fetch, comments
├── mcp/                # MCP-specific code
│   ├── index.ts
│   └── tools/          # MCP read tools
├── adapters/rest/      # REST wire format → NodeSnapshot
├── services/           # Core business logic
├── telemetry/          # Anonymous usage telemetry (PostHog)
├── commercial/         # Write path ("code mode") — commercial-licensed, see LICENSING.md
│   ├── plugin-bridge/  # WS relay to the Figma plugin, plus the image upload endpoint
│   ├── entitlement/    # Write gate: free allowance and seat checks
│   ├── commands/       # CLI subcommands: execute, reference, upload
│   ├── tools/          # Code-mode MCP tools + flcm docs
│   └── tests/          # Write-path tests
├── utils/              # Utility functions
└── tests/              # Test files

core/                   # @framelink/core — the shared read transform
├── src/                # NodeSnapshot → SimplifiedNode (walker, transformers)
└── tests/              # Unit tests + the Figma-free and bundle-purity gates

plugin/                 # @framelink/plugin — the Figma plugin and the flcm schema
├── src/preamble/       # flcm authoring surface; schema.ts is its single source
└── docs/authoring/     # Generated from the schema — never hand-edited
```

## Getting Help

- **Documentation**: Check the [Framelink docs](https://framelink.ai/docs)
- **Issues**: Search existing issues or create a new one
- **Discord**: Join our [Discord community](https://framelink.ai/discord)

## License

Files carrying the `LicenseRef-Framelink-Commercial` SPDX header are commercial-licensed (see [LICENSING.md](LICENSING.md)). Everything else is licensed under the MIT License (see [LICENSE](LICENSE)).
