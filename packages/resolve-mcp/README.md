# resolve-mcp

Lets Claude Code, Codex, T3 Code or any other agent that speaks MCP edit the project open in DaVinci Resolve Studio:
cut timelines, place clips, add titles and Fusion animation, grade, and render. The agent works on real timelines in
your project, so you can open any of them in Resolve and finish it by hand.

These are [Linker-Edit](https://github.com/FerretMedia/linker-edit)'s own Resolve tools, as an MCP server of their
own. Their code lives in Linker-Edit, in `packages/resolve-mcp`.

## What you need

- **DaVinci Resolve Studio 21.1.2 or newer**, which comes with its own MCP server (`ResolveMCP`). resolve-mcp finds it
  in Resolve's install folder and drives Resolve through it. Set Preferences → System → General → *External scripting
  using* to **Local**, and restart Resolve after changing it. The free edition has no MCP server.
- **[Node.js](https://nodejs.org) 22 or newer**, and Git.
- **[ffmpeg](https://ffmpeg.org/download.html)** on your `PATH`, for `find_silences`, frames of media files and
  renders at a loudness target. The other tools work without it.

## Install

Claude Code:

```sh
claude mcp add resolve -- npx -y github:FerretMedia/resolve-mcp
```

On Windows, outside WSL, Claude Code needs `cmd /c` in front:
`claude mcp add resolve -- cmd /c npx -y github:FerretMedia/resolve-mcp`.

Codex:

```sh
codex mcp add resolve -- npx -y github:FerretMedia/resolve-mcp
```

T3 Code, Claude Desktop, Cursor and others take the same command in their MCP settings:

```json
{ "mcpServers": { "resolve": { "command": "npx", "args": ["-y", "github:FerretMedia/resolve-mcp"] } } }
```

The first start downloads it. To update, start your agent again: `npx` fetches the latest each time it starts the server.
To remove it, `claude mcp remove resolve` or `codex mcp remove resolve`.

## Where your files go

The tools work on the project open in Resolve. Have it open before you ask the agent for anything.

Files go in the folder its MCP server starts in. For Claude Code and Codex, that's the folder you start them in. To
keep them in one place, name a folder at the end:
`claude mcp add resolve -- npx -y github:FerretMedia/resolve-mcp ~/Edits`.

In that folder:

- `backups/` has a copy of your project from before the agent changed it (see below).
- `exports/` holds the timelines the agent exports, as OTIO, EDL, FCPXML, AAF and others.
- `renders/` holds its renders, unless you ask for another folder.
- `frames/` holds the frames it looked at, for an hour.

Designs the agent saves for titles and Fusion animation go to Resolve's own templates folder on this computer. Resolve
lists them in its Effects library under "Linker AI" after its next restart.

## Backups

Before the first change the agent makes, resolve-mcp saves your project and exports it to `backups/` as a `.drp` file,
named after the project and the time. The agent's answer says where it went. To go back, import that file in Resolve's
Project Manager. The folder keeps the newest 30. If the backup fails, nothing changes, and the agent says why.

There's one backup each time your agent starts the server. If you open another project in Resolve while the agent is
working, start your agent again so that project gets a backup of its own.

## Tools

- **Read:** `resolve_context`, `list_timelines`, `get_timeline`, `list_media`, `get_clip_properties`,
  `get_transcription`, `render_options`.
- **Edit:** `create_timeline`, `duplicate_timeline`, `reframe` (a vertical or square version), `add_clips`,
  `remove_clips`, `set_clip_properties`, `add_markers`, `remove_markers`, `set_tracks`, `set_current_timeline`,
  `import_timeline`, `detect_scene_cuts`.
- **Media:** `import_media`, `organize_media`, `transcribe_in_resolve`, and `find_silences` to cut pauses.
- **Titles and animation:** `add_title`, `add_animated_title`, `add_fusion`, `save_design`.
- **Color:** `set_color`, with a LUT, a CDL or another clip's grade.
- **See and deliver:** `view_frames` shows the agent frames of a timeline or a media file, `export_timeline` writes an
  interchange file, and `render_timeline` renders, at a loudness target if you want one.

None of them deletes media, bins or projects, or opens another project. Resolve's own MCP tools, such as `run_script`,
aren't passed on to the agent. Linker-Edit's own tools aren't here either: opening other projects, starting Resolve,
captions, studying how a timeline is cut, and the edit history.

## Changes

[FerretMedia/resolve-mcp](https://github.com/FerretMedia/resolve-mcp) is a read-only copy, built from Linker-Edit for
installing. Send issues and pull requests to [Linker-Edit](https://github.com/FerretMedia/linker-edit).

In Linker-Edit's repository, `npm test -w packages/resolve-mcp` runs the tests, which with Python installed run every
Resolve script against a stand-in Resolve, and `npm run build -w packages/resolve-mcp` builds `dist/`.
