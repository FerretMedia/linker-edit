# gimp-mcp

Lets Claude Code, Codex, T3 Code or any other agent that speaks MCP make and change graphics in GIMP: thumbnails,
social posts, banners. The agent works on real GIMP files, so you can open any of them in GIMP and finish it by hand.

These are [Linker-Edit](https://github.com/FerretMedia/linker-edit)'s own graphic tools, as an MCP server of their
own. Their code lives in Linker-Edit, in `packages/gimp-mcp`.

## What you need

- **[GIMP](https://www.gimp.org/downloads/) 3.2 or newer.** On Linux, the one your distribution's package puts on
  your `PATH`.
- **[Node.js](https://nodejs.org) 22 or newer**, and Git.

## Install

Claude Code:

```sh
claude mcp add gimp -- npx -y github:FerretMedia/gimp-mcp
```

On Windows, outside WSL, Claude Code needs `cmd /c` in front:
`claude mcp add gimp -- cmd /c npx -y github:FerretMedia/gimp-mcp`.

Codex:

```sh
codex mcp add gimp -- npx -y github:FerretMedia/gimp-mcp
```

T3 Code, Claude Desktop, Cursor and others take the same command in their MCP settings:

```json
{ "mcpServers": { "gimp": { "command": "npx", "args": ["-y", "github:FerretMedia/gimp-mcp"] } } }
```

The first start downloads it. To update, start your agent again: `npx` fetches the latest each time it starts the server.
To remove it, `claude mcp remove gimp` or `codex mcp remove gimp`.

## Where your graphics go

The agent works in the folder its MCP server starts in. For Claude Code and Codex, that's the folder you start them in.
To keep every graphic in one place, name a folder at the end:
`claude mcp add gimp -- npx -y github:FerretMedia/gimp-mcp ~/Graphics`.

In that folder:

- `graphics/<name>.xcf` are the GIMP files. Every tool that changes one saves it, and when you save one in GIMP, the
  agent works on your version.
- `renders/<name>.png` is the agent's latest look at each.
- `exports/` holds the files to upload.
- `templates/` is yours: put GIMP files there, and the agent starts graphics from them. A template stays as it is,
  since the agent works on a copy.

GIMP runs without a window, starts with the first tool that needs it, and stops when your agent does.

## Tools

- **Make:** `graphic_new`, at a preset (`youtube_thumbnail`, `square`, `portrait`, `story`), a size, or as a copy of
  a template.
- **Read:** `graphic_layers`, `list_templates`, `list_fonts`.
- **Change:** `set_text`, `place_image`, `add_layer`, `set_layer`, `delete_layer`, `layer_effect`.
- **See and deliver:** `render` shows the agent the graphic, and `export` writes a PNG, JPG or WebP, under a size
  limit if you want one.

## Changes

[FerretMedia/gimp-mcp](https://github.com/FerretMedia/gimp-mcp) is a read-only copy, built from Linker-Edit for
installing. Send issues and pull requests to [Linker-Edit](https://github.com/FerretMedia/linker-edit).

In Linker-Edit's repository, `npm test -w packages/gimp-mcp` runs the tests, against your GIMP when you have one, and
`npm run build -w packages/gimp-mcp` builds `dist/`.
