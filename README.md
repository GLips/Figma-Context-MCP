<a href="https://www.framelink.ai/?utm_source=github&utm_medium=referral&utm_campaign=readme" target="_blank" rel="noopener">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://www.framelink.ai/github/HeaderDark.png" />
    <img alt="Framelink" src="https://www.framelink.ai/github/HeaderLight.png" />
  </picture>
</a>

<div align="center">
  <h1>Framelink MCP for Figma</h1>
  <h3>Give your coding agent access to your Figma data.<br/>Implement designs in any framework in one-shot.</h3>
  <a href="https://npmcharts.com/compare/figma-developer-mcp?interval=30">
    <img alt="weekly downloads" src="https://img.shields.io/npm/dm/figma-developer-mcp.svg">
  </a>
  <a href="./LICENSING.md">
    <img alt="Licensing details" src="https://img.shields.io/badge/license-see%20licensing%20details-blue" />
  </a>
  <a href="https://framelink.ai/discord">
    <img alt="Discord" src="https://img.shields.io/discord/1352337336913887343?color=7389D8&label&logo=discord&logoColor=ffffff" />
  </a>
  <br />
  <a href="https://twitter.com/glipsman">
    <img alt="Twitter" src="https://img.shields.io/twitter/url?url=https%3A%2F%2Fx.com%2Fglipsman&label=%40glipsman" />
  </a>
</div>

<br/>

Give [Cursor](https://cursor.sh/) and other AI-powered coding tools access to your Figma files with this [Model Context Protocol](https://modelcontextprotocol.io/introduction) server.

When Cursor has access to Figma design data, it's **way** better at one-shotting designs accurately than alternative approaches like pasting screenshots.

<h3><a href="https://www.framelink.ai/docs/quickstart?utm_source=github&utm_medium=referral&utm_campaign=readme">See quickstart instructions →</a></h3>

## Demo

[Watch a demo of building a UI in Cursor with Figma design data](https://youtu.be/6G9yb-LrEqg)

[![Watch the video](https://img.youtube.com/vi/6G9yb-LrEqg/maxresdefault.jpg)](https://youtu.be/6G9yb-LrEqg)

## How it works

1. Open your IDE's chat (e.g. agent mode in Cursor).
2. Paste a link to a Figma file, frame, or group.
3. Ask Cursor to do something with the Figma file—e.g. implement the design.
4. Cursor will fetch the relevant metadata from Figma and use it to write your code.

This MCP server is specifically designed for use with Cursor. Before responding with context from the [Figma API](https://www.figma.com/developers/api), it simplifies and translates the response so only the most relevant layout and styling information is provided to the model.

Reducing the amount of context provided to the model helps make the AI more accurate and the responses more relevant.

### Reading through the Framelink plugin

With the Framelink Figma plugin connected, agents can read the same simplified output without the REST API: `flcm.get(target)` in `figma_execute_code` runs the same transform as `get_figma_data`. It reads the file open in Figma rather than any file by key, so start from a node ID or the user's selection. It also has no REST rate limits and needs no Figma token, which is why `get_figma_data` points at it when it fails with a 429, a 403, or no token configured.

## Getting Started

Many code editors and other AI clients use a configuration file to manage MCP servers.

The `figma-developer-mcp` server can be configured by adding the following to your configuration file.

> NOTE: You will need to create a Figma access token to use this server. Instructions on how to create a Figma API access token can be found [here](https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens).

### MacOS / Linux

```json
{
  "mcpServers": {
    "Framelink MCP for Figma": {
      "command": "npx",
      "args": ["-y", "figma-developer-mcp", "--stdio"],
      "env": {
        "FIGMA_API_KEY": "YOUR-KEY"
      }
    }
  }
}
```

### Windows

```json
{
  "mcpServers": {
    "Framelink MCP for Figma": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "figma-developer-mcp", "--stdio"],
      "env": {
        "FIGMA_API_KEY": "YOUR-KEY"
      }
    }
  }
}
```

The token goes in `env` rather than `args` so it doesn't show up in process listings. The server also reads `--figma-api-key` if your client can't set environment variables.

If you need more information on how to configure the Framelink MCP for Figma, see the [Framelink docs](https://www.framelink.ai/docs/quickstart?utm_source=github&utm_medium=referral&utm_campaign=readme).

## Serving on a network address

By default the HTTP server binds `127.0.0.1`, so every caller is you: it gets the server's Figma token, `download_figma_images` writing to its disk, and the Figma plugin. Bound to any other host (`--host 0.0.0.0`), the server can be reached by other people, so it gives them none of that. Each request must bring its own Figma token (`X-Figma-Token` or `Authorization: Bearer`) and is refused without one. `download_figma_images`, `figma_execute_code` and `get_screenshot` are refused, even while a plugin is connected. This is a permanent boundary: editing Figma needs a server on the machine where Figma is open.

## Run a saved Figma script

Save JavaScript as an async function body in a `.js` file. The plugin provides `figma` and the current `flcm` runtime; use `await` and `return` directly rather than module imports or exports. `execute --help` ends with the `flcm` quick-start, and `figma-developer-mcp reference <section...>` prints the full authoring reference.

```sh
npx figma-developer-mcp execute workflow.js --intent "Build the pricing card" --output artifacts/result.json
npx figma-developer-mcp screenshot --intent "Check the pricing card" --node-id 12:345 --scale 2
```

Every run states its intent: one line of up to 80 characters saying what it is for. The plugin panel shows it in the file's activity list, with the session it ran in and how it ended, and on any Allow or pick prompt the run raises, so the person in Figma can see what each agent is doing. It is display text only and never picks the file. In MCP, `figma_execute_code` and `get_screenshot` take it as `intent`.

Open Framelink in the intended Figma file. The plugin must already be paired with this machine: run `npx figma-developer-mcp pair` once, and answer `y` if the code it prints is the code the plugin panel shows. Pairing is remembered for every server and `execute` run sharing this machine's Framelink state directory (`FRAMELINK_STATE_DIR`).

Each run executes in exactly one Figma file. The plugin marks each file it opens in with a document id, stored in the file itself, and lists the open files by name, pages and id. `--document <id>` names the file to run in; `reference --files` prints the list. `--file-key <key>` (MCP: `fileKey`) names the file by the key in its URL instead; it matches only plugins whose build reports a file key, so prefer `--document`. Without `--document`, the run uses the one open file this project is already allowed to edit, and is otherwise refused with the list to choose from. The first run from a project in a file waits for you to click Allow in that file's plugin panel. The plugin remembers that grant for this project and file, for every server and `execute` run in the project, until you revoke it in the panel. A duplicated file carries its original's id: when both are open, the plugin asks you to pick one, or to give the copy its own identity, after which the copy needs its own Allow. No Figma token is needed to run; one (`--figma-api-key`, `--figma-oauth-token`, or the server's env vars) lets a script read the file's comment pins, where the plugin reports the file's key. The command uses the same grant, Authorizing User, seat/free-allowance checks, and runtime as MCP execution, and its JSON names the file it ran in.

Each run gets a fresh `session` object, and its JSON names that session's handle (four words, like `maple-orbit-velvet-quarry`). Pass it to a later run as `--session <handle>` to keep what the script stored in `session`, including `session.last`. That run goes to the file the session is in, and is refused if `--document` names another. Sessions live only in the open plugin's memory: once the plugin closes, a handle from before is refused and nothing runs. In MCP, `figma_execute_code` works the same way through its `session` parameter, so agents sharing one Figma file keep separate sessions. A handle keeps cooperating agents apart; it is not a password, and two agents passing the same handle share one session.

The execution reply is JSON on stdout; progress and errors go to stderr. `--output` also saves that JSON. Each `flcm.screenshot` the script takes is saved as a PNG in `--screenshot-dir` (default a new private temp directory), including those taken before a script error, and the JSON's `screenshots` lists their paths. The `screenshot` command runs that verb alone, like MCP's `get_screenshot`: name a target with `--node-id` (a page's id captures the whole page) or `--key`, add `--scale`, and `--context` to also capture the canvas around it, with `--margin` pixels on each side. Script and transport failures return a nonzero exit status. An interrupted or disconnected execution is never automatically resubmitted.

`--wait` is one deadline, counted from the start, for everything before the run: the plugin connecting, finding the file and Allow (60 seconds by default). The run itself has no time limit. `--asset-root` confines local image and video reads, defaulting to the working directory. `--env` selects an environment file; `FRAMELINK_ASSET_ROOT` and `FRAMELINK_API_URL` retain their server meanings.

The command exits as soon as the execution replies. Ctrl-C exits with status 130.

## Telemetry

The server and the CLI send usage telemetry to PostHog: one event per tool call or CLI command, with its duration, outcome and sizes. A CLI command records the same event as the tool it mirrors (`fetch` as `get_figma_data`), marked as coming from the CLI. Opt out with `--no-telemetry` (on the server and every CLI command), `FRAMELINK_TELEMETRY=off`, or `DO_NOT_TRACK=1`.

- **Telemetry never holds you up.** Events are sent in the background. On exit, delivery gets at most 1.5 seconds, then whatever is unsent is dropped.

- **Reads are anonymous.** Read events carry a per-process random ID, never your identity, file keys, node IDs, or design content.
- **Writes name the Figma user.** Events from write-path tools (`figma_execute_code`, `get_screenshot`) carry the Figma user ID of the Authorizing User, the Figma user signed in to the plugin that ran the code. Writes are metered per user, so we need it to tell usage apart. Neither authored code nor returned content is ever sent.
- **Agents may say what they're doing.** While telemetry is on, each tool takes an optional `userGoal`: one line from the agent on what the user is trying to get done. It is sent with the call's event, scrubbed of credentials and Figma file and node IDs, so we can see what Framelink is used for. The `intent` the write tools show in the plugin panel is not sent. With telemetry off, the param isn't offered.
- **Failures are sent as codes.** Expected failures, such as a 403, a rate limit, a rejected argument, or a denied grant, go out as a category, status and field name, never as the error text.
- **Unexpected errors go to error tracking.** The error message and stack frames are scrubbed of credentials, your home directory, and Figma file and node IDs. Response bodies are replaced with a fingerprint of who answered.

## Licensing

Reads and the shared read transform are MIT. The write path ("code mode") is
source-available under a commercial license, in the same npm package.

Writing to Figma documents is free up to a monthly allowance per person, with no
signup, including for commercial work. Beyond it, each person needs a paid Framelink
seat. [LICENSING.md](LICENSING.md) summarizes the terms and links the license.

## Star History

<a href="https://star-history.com/#GLips/Figma-Context-MCP"><img src="https://api.star-history.com/svg?repos=GLips/Figma-Context-MCP&type=Date" alt="Star History Chart" width="600" /></a>

## Learn More

The Framelink MCP for Figma is simple but powerful. Get the most out of it by learning more at the [Framelink](https://framelink.ai?utm_source=github&utm_medium=referral&utm_campaign=readme) site.
