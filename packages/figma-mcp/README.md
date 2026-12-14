# figma-mcp

Lets Claude Code, Codex, T3 Code or any other agent that speaks MCP make and change graphics in Figma: thumbnails,
social posts, banners. The agent works in a file open in your Figma desktop app, and you see each change as it makes
it.

These are [Linker-Edit](https://github.com/FerretMedia/linker-edit)'s own Figma tools, as an MCP server of their
own. Their code lives in Linker-Edit, in `packages/figma-mcp`.

## What you need

- **[Figma desktop](https://www.figma.com/downloads/).** Plugins in development run only there, not in a browser.
- **[Node.js](https://nodejs.org) 22.13 or newer**, and Git.

## Install

Claude Code:

```sh
claude mcp add figma -- npx -y github:FerretMedia/figma-mcp
```

On Windows, outside WSL, Claude Code needs `cmd /c` in front:
`claude mcp add figma -- cmd /c npx -y github:FerretMedia/figma-mcp`.

Codex:

```sh
codex mcp add figma -- npx -y github:FerretMedia/figma-mcp
```

T3 Code, Claude Desktop, Cursor and others take the same command in their MCP settings:

```json
{ "mcpServers": { "figma": { "command": "npx", "args": ["-y", "github:FerretMedia/figma-mcp"] } } }
```

Then import its plugin in Figma, once:

1. Start your agent, so figma-mcp writes its plugin to `~/.figma-mcp/plugin` in your home folder.
2. In Figma desktop, open any design file and choose **Plugins → Development → Import plugin from manifest…**, then
   pick `manifest.json` in that folder.

The first start downloads figma-mcp. To update, start your agent again: `npx` fetches the latest each time it starts the server.
To remove it, `claude mcp remove figma` or `codex mcp remove figma`, remove its plugin in Figma under
**Plugins → Development → Manage plugins in development**, and delete `~/.figma-mcp`.

## Use it

Open the file you want the agent to work in, and run the plugin there: **Plugins → Development → figma-mcp**. Figma
says "figma-mcp can work in this file now". The agent works in the file you ran the plugin in last. Run it in another
file to move the agent there.

A graphic is a frame on the file's current page. The agent's renders go to `renders/<graphic>.png` and its exports to
`exports/`, in the folder its MCP server starts in: for Claude Code and Codex, the folder you start them in. To keep
them in one place, name a folder at the end: `claude mcp add figma -- npx -y github:FerretMedia/figma-mcp ~/Graphics`.

The plugin talks to figma-mcp on your computer only, on port 4321, with a key only your computer knows. One agent
works in Figma at a time. To use another port, set `FIGMA_MCP_PORT`, and run the plugin again so it picks it up.

## Tools

- **Make:** `graphic_new`, at a preset (`youtube_thumbnail`, `square`, `portrait`, `story`), a size, or as a copy of
  another graphic in the file.
- **Read:** `graphic_layers`, `list_fonts`.
- **Change:** `set_text`, `place_image`, `add_layer`, `set_layer`, `delete_layer`, `layer_effect`, and `figma_run`
  for anything else Figma's plugin API can do.
- **See and deliver:** `render` shows the agent the graphic, and `export` writes a PNG or JPG, under a size limit if
  you want one.

## Changes

[FerretMedia/figma-mcp](https://github.com/FerretMedia/figma-mcp) is a read-only copy, built from Linker-Edit for
installing. Send issues and pull requests to [Linker-Edit](https://github.com/FerretMedia/linker-edit).

In Linker-Edit's repository, `npm test -w packages/figma-mcp` runs the tests, and `npm run build -w packages/figma-mcp`
builds `dist/`.
