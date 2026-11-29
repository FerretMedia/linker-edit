# Plan: graphic design in Figma

## What changes

- **A third kind of project: Graphic design.** Next to video projects in Resolve and graphic projects in GIMP, a project can be a **Graphic design**, worked on in a Figma file. Add project offers it beside Graphic.
- **Our own Figma plugin.** Linker-Edit ships a Figma plugin that the user imports once in the Figma desktop app (Plugins → Development → Import plugin from manifest) and runs in the file they want the agent to work on. The plugin connects to the Linker-Edit server on this computer over a WebSocket and runs our tools with Figma's plugin API. This is the same choice we made for Resolve (PR #5) and GIMP (#77): our own bridge, our own typed tools.
- **No limits.** Figma's own MCP server counts tool calls against the user's plan, and a Starter or view seat gets only a handful a month. Our plugin runs inside the user's own Figma, so it has no quota, sees the whole file, and can do anything the plugin API can.
- **The same tools as GIMP.** A graphic design project lists the GIMP tools by the same names (`graphic_new`, `graphic_layers`, `set_text`, `place_image`, `set_layer`, `add_layer`, `delete_layer`, `layer_effect`, `render`, `export`, `list_fonts`), so the thumbnail and social skills work unchanged. A graphic is a top-level frame on the file's current page.
- **One escape hatch, `figma_run`.** It runs a short plugin-API script in the file and returns its JSON result. That is how the agent reaches components, variables, auto layout and the rest of Figma without a tool for each. This differs from GIMP, which has no run-any-code tool. In Figma the plugin API is the documented, sandboxed surface, it can touch only the open file, and every change is undoable in Figma.
- **The agent sees its work.** `render` exports the frame as PNG, saves it to `renders/<name>.png` in the project folder, and returns it as an image, as GIMP's does. The Graphic panel shows it.

## How the plugin reaches the server

```
Figma desktop                                     Linker-Edit server (this computer)
┌───────────────────────────────┐                 ┌───────────────────────────────┐
│ code.js  (plugin API, figma.*) │ postMessage     │ /figma WebSocket              │
│        ⇅                       │ ⇄  ui.html  ⇄ ──┼─ token checked on connect     │
│ ui.html (hidden iframe, WS)    │   ws://localhost│ FigmaBridge: files by id      │
└───────────────────────────────┘                 │ figma tools → call(op, args)  │
                                                  └───────────────────────────────┘
```

- Only the plugin's iframe may open a network connection, so `ui.html` holds the WebSocket and passes requests to `code.js` with `postMessage`.
- The manifest lists `ws://localhost:<port>` in both `networkAccess.allowedDomains` and `devAllowedDomains`, as plugins people import from a manifest do, since Figma's docs don't say the dev list alone covers them. The server writes the plugin into `~/LinkerEdit/figma-plugin/` with the configured port and a token baked into `ui.html`, so another web page on this computer can't drive the user's Figma. Settings shows that folder and the import steps.
- A file is known by an id the plugin stores in the file itself (`figma.root.setPluginData`). The manifest sets `enablePrivatePluginApi`, which Figma's docs say opens `figma.fileKey` to local plugins too. The plugin sends it as `key`, which builds the Open in Figma link and tells a duplicated file (which inherits the original's id) from the original. The plugin sends `{ hello: { file, key, name, version } }` first.
- Several Figma files can have the plugin open at once. A project is linked to one file: the first one connected while the project has none, or the one the user picks in the project's settings. Every unlinked project takes that first file (the user's call, 2026-11-29).

## Data shapes

```ts
type ProjectKind = "video" | "setup" | "graphic" | "design";
type WorksIn = "resolve" | "gimp" | "figma";

// shared/project-kind.ts, one row:
design: { ownsResolveProject: false, worksIn: "figma", panels: ["graphic"], skills: ["design", "graphic"] },  // "history" joins in PR 3

// The project's link to its file, in linker-edit.json:
interface FigmaLink { file: string; key: string | null; name: string }

// shared/protocol.ts
type FigmaStatus =
  | { state: "no_plugin"; folder: string }            // nothing connected yet: import and run the plugin
  | { state: "connected"; files: { file: string; name: string }[] };

// The wire, one JSON message per frame, the GIMP bridge's shape:
type FigmaRequest = { id: number; op: FigmaOp; args: Record<string, unknown> };
type FigmaReply = { id: number; ok: unknown } | { id: number; error: string };
```

`FigmaOp` is the tool names above plus `figma_run`. The plugin's `code.ts` holds one function per op in a table, typechecked against `@figma/plugin-typings`, and built to `code.js` with the app.

Images travel as base64: `place_image` sends the picture's bytes to the plugin (`figma.createImage`), and `render` and `export` send back what `exportAsync` made. Fonts load with `figma.loadFontAsync` before any text changes.

## Decisions to confirm

- **Its own kind, labelled Graphic design.** The kind table says a new kind is a row, and Figma differs from GIMP in where the file lives (Figma's cloud, not the project folder), how history works and what Open does. A skill marked `kind: graphic` is listed in both.
- **`figma_run` exists.** It is the "not limited" part of the request. The typed tools stay the first choice, and the rules say so. It runs the script with `eval` of an async function, as figma-console-mcp's plugin does; Figma's docs don't cover it, so the live check proves it.
- **Exports are PNG or JPG.** Figma's `exportAsync` has no WebP and no quality setting, so `max_bytes` refuses an oversize file and suggests JPG.

## PRs in landing order

| PR | Branch | Builds on | Review before merge |
| --- | --- | --- | --- |
| 0 | `plan/figma` (this plan) | trunk | yes |
| 1 | `feat/figma-bridge` | trunk | no, no UI |
| 2 | `feat/figma-projects` | 1 | yes, new kind in Add project, status and panel |
| 3 | `feat/figma-history` | 2 | yes, history panel for Figma |

## PR 1: `feat/figma-bridge`

- [ ] Edits: new `apps/desktop/figma-plugin/` (`manifest.json`, `code.ts`, `ui.html`), new `server/figma/*` (`bridge.ts`, `plugin.ts`, `tools.ts`, tests), the `/figma` upgrade in `server/http.ts`, the build step that compiles `code.ts`.
- [ ] Builds: the plugin and its op table; the server's WebSocket endpoint with its token check; `FigmaBridge` (connections by file, `call(file, op, args)` with a timeout, the file's connection gone ends its calls with an error that says to run the plugin again); writing the plugin folder with port and token; the tools.
- [ ] You see: nothing yet.
- [ ] Unit: a fake plugin over a real WebSocket (hello, call and reply, wrong token refused, two files, a disconnect mid-call, a timeout). `code.ts` typechecks against `@figma/plugin-typings`.
- [ ] Live: in Figma desktop, import the written manifest, run the plugin in a scratch file, and run `npm run test:figma`: a 1280×720 frame, a title set to a long line with `fit: "shrink"`, a photo placed with `cover`, a render and a PNG export. Pass: the frame holds a text node with the new words narrower than its box, the photo fills its slot, and the PNG is 1280×720.

## PR 2: `feat/figma-projects`

- [ ] Edits: `shared/project-kind.ts`, `shared/protocol.ts`, `server/projects/store.ts`, `server/app.ts`, `server/rules.ts`, `server/agents/linkerMcp.ts`, `server/providers/claude.ts` and `codex.ts`, Add project, the sidebar footer status, Settings, `GraphicPreview.svelte`, `e2e/figma.spec.ts`.
- [ ] Builds: the `design` row, and a `skills` field on each row so design projects list graphic skills; Add project, Graphic design; the project's file link; per-kind rules and tool list; the footer shows the plugin's state for a Figma project; Settings, Figma shows the plugin folder and the import steps; Open in Figma opens the linked file.
- [ ] You see: Add project, Graphic design. With the plugin running, a chat asks for a thumbnail and the panel fills in.
- [ ] Unit: a design project's tool list has the Figma tools and no Resolve or GIMP ones. A design turn runs beside a video turn.
- [ ] e2e: a replayed Claude turn with the fake plugin. Pass: the panel shows the replayed render and the footer shows the plugin connected.
- [ ] Screenshots: Add project with Graphic design, the plugin-not-running state, a project mid-turn, desktop and phone width.

## PR 3: `feat/figma-history`

- [ ] Each turn that changed the file ends with a Figma version (`figma.saveVersionHistoryAsync`) named after the request, and a commit of `renders/`. The history panel shows each version's render. Restore is Figma's own, so the panel links to the file's version history.

## Later, not in this plan

- **Templates from Figma components.** The template library lists GIMP files today. Figma components and frames in a library file are the natural templates here.
- **The plugin on another computer.** The plugin talks to the server on `localhost`. A Figma on a laptop driving a server on the edit PC needs the tailnet address in the manifest.
- **Publishing the plugin** to the Figma Community, so no import step is needed.
