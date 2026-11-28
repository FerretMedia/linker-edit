# Plan: graphic projects in GIMP

## What changes

- **A second kind of project.** Next to video projects in Resolve, a project can be a **Graphic**. It holds one or more GIMP files (`.xcf`) plus their exports: a YouTube thumbnail, a social post, a banner. **Add project** asks which kind first.
- **Our own GIMP tools.** Agents edit the image through tools we write. A plug-in script we ship runs inside a GIMP that Linker-Edit starts in the background (`gimp-console`, no window). Our server talks to it over a local socket. This is the same choice we made for Resolve in PR #5. The community GIMP MCPs mostly hand the agent a "run any Python" tool. Ours are typed, tested and listed per project kind.
- **Templates.** A template is any GIMP file the user made. Text layers are the text to change. Layers named like `{photo}` are image slots. The agent opens a copy, changes the text, drops photos into slots, renders a preview it can see, and exports. The template itself stays untouched unless the user asks to change the template.
- **The agent sees its work.** Every render comes back to the agent as an image, the same way `view_frames` does today. It checks the text fits and reads at thumbnail size before it exports.
- **Open in GIMP.** A button opens the file in the user's own GIMP to finish by hand. When the user saves there, the agent's next tool call loads the saved file first.
- **Video projects can ask for a thumbnail.** The last PR lets a video project make a thumbnail project next to it, with frames from its timeline.

The UI word is **Graphic**, not GIMP, so a later Photoshop or Krita bridge needs no rename. The user confirmed it on 2026-11-29.

## What the spike measured

Run on this PC (Windows 11, GIMP 3.2.8 installed with `winget install GIMP.GIMP.3`). Scripts are in [`docs/graphics-spike/`](graphics-spike/). Rerun them with `gimp-console-3.2.exe -i -n --quit --batch-interpreter python-fu-eval -b "exec(open(r'<script>').read())"` and `SPIKE_OUT` set to an output folder.

| Question | Answer | Evidence |
| --- | --- | --- |
| Can GIMP run with no window and our Python? | Yes. GIMP 3's `gi.repository.Gimp` API works under `gimp-console` with `python-fu-eval`. | `make_template.py` made a 1280×720 XCF with a text layer and two image layers |
| Does a text layer stay editable after we change it? | Yes. After `set_text` and saving, the reopened file still has a `TextLayer` with the new text and the old font and size. | `fill_template.py` printed `IS_TEXT True OLD TITLE`, then `FILLED [('{title}', 'TextLayer'), …]` |
| How slow is a cold start? | 4.7 to 5.4 s per call, of which under 0.9 s is our work. | `WALL make_template 5355ms`, `WALL fill_template 4746ms` |
| How fast is a GIMP kept running? | Open 29 ms, set text 6 to 66 ms, render a 1280×720 PNG 305 to 486 ms. | `server.py` + `client.mjs`, one warm `gimp-console` on a socket |
| Does a photo stay inside its slot? | Only if we crop it. Cover-scaling alone spilled 167 px past the slot. Resizing the layer to the slot's bounds after scaling fixes it. | `filled.png` (spilled), `fit.py` printed `PHOTO (740, 110) 500 500` |
| Does a long title fit its box? | Only if we shrink it. A 96 px title ran over the photo. Stepping the size down until the layer is narrower than the box works. | `fit.py`: `TITLE 32.0 607 box 640` |

Two gotchas for the bridge:

- `set_color` on a text layer before `insert_layer` is lost. Style after inserting.
- Python's `SystemExit` inside `python-fu-eval` does not end `gimp-console`. The server ends the worker by killing its process.

Still unproven:

- **PSD templates.** Not tested, and not needed now. The user's templates are GIMP files (2026-11-29).
- **Mac.** GIMP's `gimp-console` path inside `GIMP.app` and its Python on macOS are untested.
- **A live GIMP window.** A plug-in inside the user's open GIMP, so edits show as they happen, is not in this plan. See Later.

## PRs in landing order

| PR | Branch | Builds on | Review before merge |
| --- | --- | --- | --- |
| 0 | `plan/graphics-projects` (this plan and the spike scripts) | trunk | yes |
| 1 | `refactor/project-kind` | trunk | no, nothing on screen changes |
| 2 | `feat/gimp-bridge` | trunk | no, no UI |
| 3 | `feat/graphic-projects` | 1 and 2 | yes, new project kind in Add project, new panels |
| 4 | `feat/graphic-history` | 3 | yes, new history panel for images |
| 5 | `feat/templates` | 3 | yes, new template library |
| 6 | `feat/graphic-skills` | 3 | yes, it shapes what the agent makes |
| 7 | `feat/video-thumbnail` | 3 and 5 | yes, new button in video projects |

```
trunk ─┬─ 1 refactor/project-kind ─┐
       └─ 2 feat/gimp-bridge ──────┴─ 3 feat/graphic-projects ─┬─ 4 feat/graphic-history
                                                               ├─ 5 feat/templates ─── 7 feat/video-thumbnail
                                                               └─ 6 feat/graphic-skills
```

1 and 2 start from trunk and run in parallel. 3 stacks on both (branch from 1, merge 2 in, rebase onto trunk once both land). 4, 5 and 6 stack on 3 and are independent of each other. 7 needs 5's template library.

Files each PR may touch (paths under `apps/desktop/`):

- 1: `server/projects/store.ts`, `shared/protocol.ts` (`ProjectSummary`), `server/app.ts`, `server/rules.ts`, `server/collections/collections.ts`, the 47 places that read `setup` today in `server/` and `src/`, their tests, `e2e/*` fixtures that write `setup`.
- 2: new `server/gimp/*` (`find.ts`, `worker.ts`, `bridge.py`, `tools.ts`, tests), `scripts/` for a live check, `.github/workflows/ci.yml` if a CI job installs GIMP.
- 3: `shared/protocol.ts` (`ProjectSource`, `GimpStatus`), `server/projects/store.ts` (kind row), `server/app.ts` (turn gate, add-project), `server/rules.ts` (per-kind rules), `server/providers/claude.ts` and `codex.ts` (per-kind instructions and tool lists), `server/agents/linkerMcp.ts`, `server/http.ts`, `server/library/scan.ts` (`.xcf`), `src/lib/components/AddProjectDialog.svelte`, `src/routes/+page.svelte`, `src/lib/components/sidebar/SidebarFooter.svelte`, `SidebarProject.svelte`, `src/lib/labels.ts`, a new `GraphicPreview.svelte`, `e2e/graphics.spec.ts`.
- 4: `server/history/*` (an image snapshot type), the history panel component, `e2e/graphics.spec.ts`.
- 5: `server/collections/*` (a `templates/` folder per brand, sub-brand and series), a new `server/templates/*`, `AddProjectDialog.svelte`, the Brands page, `e2e/templates.spec.ts`.
- 6: new `skills/thumbnails/`, `skills/social-graphics/`, `skills/templates/`, `server/skills/skills.ts` (the `kind` front matter field).
- 7: `server/app.ts`, `server/resolve/*` (a still from the timeline), `src/routes/+page.svelte`, `e2e/graphics.spec.ts`.

## Data shapes

A project has a kind. Today a brand's setup project is a boolean beside a Resolve link, and 47 places check it. PR 1 turns that into one field, and PR 3 adds a row:

```ts
type ProjectKind = "video" | "setup" | "graphic";

interface SavedProject {
  id: string;
  dir: string;
  name: string | null;
  kind: ProjectKind;
  /** Only a video project has one. */
  link: ResolveLink | null;
  local: LocalLink;
  icon: ProjectIcon | null;
  pinned: boolean;
  archived: boolean;
  collection?: ProjectCollection | null;
  autonomous?: boolean;
}
```

What differs per kind lives in one table, not in `if (saved.setup)` checks:

```ts
interface KindRules {
  /** Takes Resolve for the whole turn. Only video does. */
  usesResolve: boolean;
  /** Rules text at the top of the agent's instructions. */
  rules: () => string;
  /** The tools the linker MCP server lists for this kind. */
  tools: readonly ToolName[];
  /** Panels the project page shows. */
  panels: readonly ("preview" | "history" | "projectFile" | "graphic")[];
}
const KINDS: Record<ProjectKind, KindRules>;
```

`linker-edit.json` keeps `setup: true` readable from older files. A graphic project writes `kind: "graphic"` and `version: 2`. An older Linker-Edit ignores a file with another version (`store.ts`, "ignored rather than misread"), so it never treats a graphic project as a Resolve project.

A graphic project's folder:

```
<project>/
  linker-edit.json
  graphics/<name>.xcf     the working files
  renders/<name>.png      the latest preview of each, for the panel and the history
  exports/<name>.<ext>    what the user uploads
```

The bridge speaks one JSON object per line over `127.0.0.1` on a free port, with a token the server passes to the worker at start:

```ts
type BridgeRequest = { id: number; token: string; op: BridgeOp; args: Record<string, unknown> };
type BridgeReply = { id: number; ok: unknown } | { id: number; error: string };
```

The agent's tools (PR 2 builds them, PR 3 lists them for graphic projects):

| Tool | Does |
| --- | --- |
| `graphic_new` | A new XCF at a size or a preset (YouTube thumbnail 1280×720, square 1080×1080, portrait 1080×1350, story 1080×1920), or a copy of a template |
| `graphic_layers` | The layer tree: name, kind (text, image, group), bounds, visible, opacity, and for text the words, font, size and color. Names missing fonts. |
| `set_text` | Changes a text layer's words, font, size or color. `fit: "shrink"` steps the size down until it fits the layer's box. |
| `place_image` | Puts a picture into a slot layer, `cover` (cropped to the slot) or `contain`, with an optional focus point |
| `set_layer` | Moves, resizes, hides, shows, reorders or changes the opacity of a layer |
| `add_layer` | Adds a text, image, or filled shape (rectangle, ellipse) layer |
| `delete_layer` | Removes a layer |
| `layer_effect` | One of a fixed list: drop shadow, outline, blur, brightness and contrast, saturation |
| `render` | Saves `renders/<name>.png` and returns it as an image, optionally also at 168×94 to check it reads small |
| `export` | PNG, JPG or WebP to `exports/`, with an optional byte limit (YouTube's 2 MB) |
| `list_fonts` | The fonts this computer's GIMP has |

Every tool that changes the image saves the XCF right after, so a crash loses nothing and Open in GIMP always shows the latest.

## Decisions already made

- The user wants this as its own project kind, picked when adding a project (2026-11-29).
- The user's templates are GIMP files. They start a project by copying one in (2026-11-29), so PR 3 lets a new Graphic start from any `.xcf` on disk.
- GIMP is driven by our own tools, not a third-party GIMP MCP (same reason as Resolve, PR #5).
- One `gimp-console` stays running per computer while graphic projects are in use and quits after 10 idle minutes. The spike measured 5 s per cold start against under 0.5 s warm.
- Graphic turns don't take Resolve. Today one turn runs app-wide because Resolve can only do one thing (`turnOwner`, `server/app.ts:194`). A graphic turn runs beside a video turn. The worker handles one call at a time, so two graphic turns queue.
- No "run any GIMP Python" tool. When real use shows a missing tool, we add that tool.

## PR 1: `refactor/project-kind`

- [ ] Depends on: trunk.
- [ ] Edits: `store.ts`, `protocol.ts`, `app.ts`, `rules.ts`, `collections.ts`, and each reader of `setup`.
- [ ] Builds: `kind: "video" | "setup"` on `SavedProject` and `ProjectSummary`, and the `KINDS` table. Every `setup` check reads the table. `linker-edit.json` files with `setup: true` load as `kind: "setup"`, and missing means `"video"`.
- [ ] You see: nothing new. Brand setup, Add project and video turns work as before.
- [ ] Unit: `npm test` green. A store test loads a pre-PR `linker-edit.json` with `setup: true` and one without, and gets `setup` and `video`.
- [ ] Live: start the app on a copy of `~/LinkerEdit`. A brand's setup project still opens with its ThreadStarter and no Preview panel, and a video project still shows its Resolve pill. Pass: both look as they do on trunk.
- [ ] Perf: none. No hot path changes.
- [ ] `grep -rn "\.setup\b" server src` finds no reader left outside the store's file parsing.

## PR 2: `feat/gimp-bridge`

- [ ] Depends on: trunk.
- [ ] Edits: new `server/gimp/*`, a live-check script, CI.
- [ ] Builds: `find.ts` finds GIMP 3.2 or newer (`%LOCALAPPDATA%/Programs/GIMP 3`, `Program Files/GIMP 3`, `/Applications/GIMP.app`) and reports `not_installed` with a link to gimp.org. `worker.ts` starts `gimp-console` with `bridge.py`, waits for its ready line, restarts it if it dies, and kills it on idle and on quit. `tools.ts` holds the tools in the table above. Before each call it compares the XCF's modified time with what the worker loaded and reloads when the user saved in GIMP.
- [ ] You see: nothing yet.
- [ ] Unit: tools against a fake bridge on the socket (request and reply shapes, reload on a newer file, restart after the worker dies). The same tests run against real GIMP when `find.ts` finds one and are skipped otherwise.
- [ ] Live: `npm run test:gimp` makes a template, fills it with a long title and a 4:3 photo, renders, and exports. Pass: the reopened XCF's title is still a `TextLayer` with the new words, the photo layer's bounds equal the slot's, the title layer is narrower than its box, and the PNG is 1280×720 and under 2 MB.
- [ ] Perf: metric is wall time per tool call. Probe `test:gimp` logs each call. Baseline from the spike (no trunk baseline exists): cold start 5.4 s, `set_text` 66 ms, render 486 ms. Fail when a warm `set_text` exceeds 200 ms or a warm 1280×720 render exceeds 1 s.

## PR 3: `feat/graphic-projects`

- [ ] Depends on: PR 1 and PR 2.
- [ ] Edits: see the file list above.
- [ ] Builds: the `graphic` row in `KINDS`. Add project gets a **Graphic** choice with a name and a size preset. Its rules say it is a graphic and list the GIMP tools. Claude's and Codex's instructions come from the kind (today Codex gets a fixed `VIDEO_ONLY`, `server/providers/codex.ts`). The linker MCP server lists the kind's tools only. A graphic turn skips the Resolve gate, history, `.drp` backups and the Resolve pill. The pill becomes GIMP's state for a graphic project. **Start from a file** copies any `.xcf` the user picks into `graphics/`. A **Graphic** panel shows the latest render and refreshes after each `render`. **Open in GIMP** starts `gimp-3.exe <file>`. The library counts `.xcf` as graphics.
- [ ] You see: Add project, Graphic, "YouTube thumbnail". A chat asks for a thumbnail. The panel fills in as the agent works.
- [ ] Unit: the store round-trips a graphic project (`version: 2`, `kind: "graphic"`). A graphic turn starts while a video turn holds Resolve. A graphic project's tool list has no Resolve tools, and a video project's has no GIMP tools.
- [ ] e2e: `e2e/graphics.spec.ts` adds a Graphic with a replayed Claude turn and the fake bridge. Pass: the panel shows the replayed render, and the footer shows GIMP's state, not Resolve's.
- [ ] Live: in the real Electron app with real GIMP and a real Claude turn: "Make a YouTube thumbnail that says I TRIED A GIMP MCP, with this photo" plus a photo. Pass: `exports/*.png` is 1280×720, `graphics/*.xcf` has a text layer with those words, the agent called `render` at least once before `export`, and Open in GIMP opens the file.
- [ ] Live: start a video turn in another project, then a graphic turn. Pass: both run.
- [ ] Screenshots: Add project with the Graphic choice, a graphic project mid-turn, the GIMP-not-installed state, at desktop and phone width.
- [ ] Perf: metric is time from send to the first render in the panel. Probe the e2e run with a replay. Baseline is the replay itself with no GIMP time. Fail when the panel shows the render more than 1 s after the bridge returned it.

## PR 4: `feat/graphic-history`

- [ ] Depends on: PR 3.
- [ ] Edits: `server/history/*`, the history panel, `e2e/graphics.spec.ts`.
- [ ] Builds: each turn that changed an XCF ends in a commit of `graphics/` and `renders/`, like video timeline snapshots. The history panel shows each version as its render. Restore puts that version's XCF back and saves a new version, so restore is undoable.
- [ ] You see: a row of thumbnails, one per turn, and a Restore button.
- [ ] Unit: two turns make two commits, and a restore makes a third that matches the first.
- [ ] Live: make a thumbnail, ask for a red title, restore the first. Pass: the XCF's title is white again and three versions are listed.
- [ ] Perf: metric is commit time at turn end. Probe a 20 MB XCF. Fail above 1 s.

## PR 5: `feat/templates`

- [ ] Depends on: PR 3.
- [ ] Edits: `server/collections/*`, new `server/templates/*`, `AddProjectDialog.svelte`, the Brands page, `e2e/templates.spec.ts`.
- [ ] Builds: templates live in `~/LinkerEdit/templates/` (Your own) and `collections/<slug>/templates/` (each brand, sub-brand and series), like skills. The user adds one by dropping `.xcf` files, the way skills are imported (#63). Add project, Graphic, can start from a template, which copies it into the project. Tools `list_templates` and `graphic_new` from a template are listed. **Edit template** opens a template itself as a graphic project whose saves go back to the library.
- [ ] You see: a Templates list on the Brands page with a preview of each, and templates in Add project.
- [ ] Unit: the template list stacks Your own, brand, sub-brand and series, and a later one with the same name wins (as skills do). A new project from a template leaves the template file byte-for-byte the same.
- [ ] Live: drop one of the user's own templates, start a project from it, and ask for a new title and photo. Pass: the export has the new title in the template's font and the template file is unchanged.
- [ ] Perf: none beyond PR 2's.

## PR 6: `feat/graphic-skills`

- [ ] Depends on: PR 3.
- [ ] Edits: `skills/*`, `server/skills/skills.ts`.
- [ ] Builds: built-in skills `thumbnails` (few big words, contrast, a face, the timestamp corner kept clear, check at 168×94), `social-graphics` (sizes and safe areas per platform), `templates` (read the layers first, change only what was asked, render before export). A skill may say `kind: graphic` or `kind: video` in its front matter, and only matching skills are listed. Today every project lists every skill (`collections.ts:411`).
- [ ] You see: graphic projects list only graphic skills in Settings, Skills.
- [ ] Unit: a graphic project's rules list `thumbnails` and not `color-grading`.
- [ ] Live: a blind pair. The same thumbnail request runs with and without the skills. The user picks the better one without knowing which is which. Pass: the user picks the one with skills in at least 2 of 3 pairs.
- [ ] Perf: the skill list fits the rules budget the `agent-context-budget` CI job checks.

## PR 7: `feat/video-thumbnail`

- [ ] Depends on: PR 3 and PR 5.
- [ ] Edits: `server/app.ts`, `server/resolve/*`, `src/routes/+page.svelte`, `e2e/graphics.spec.ts`.
- [ ] Builds: a **Thumbnail** button in a video project. It makes a graphic project next to it in the same brand or series, named after the video, and starts it with the video's title from its brief, the series' thumbnail template when one exists, and 6 candidate stills from the main timeline.
- [ ] You see: Thumbnail in a video project. One click later a graphic project is working on it.
- [ ] Unit: the new project lands in the video's series, with the brief's title in its first message.
- [ ] Live: on a scratch video project with Resolve open. Pass: 6 stills land in the new project's folder and the export uses one of them.
- [ ] Perf: metric is still grabbing time. Fail above 10 s for 6 stills.

## Later, not in this plan

- **A live GIMP window.** A plug-in in the user's own GIMP, so they watch edits happen. Needs its own spike (GIMP's main loop with a socket inside a GUI plug-in).
- **Cut out a person.** Background removal on the local GPU, which fits the local-only rule for transcription. GIMP has no built-in one.
- **Learn a brand's look.** Brand setup studies example thumbnails like it studies example videos and writes fonts, colors and layout into the brand brief.
- **Photoshop, Krita, Affinity.** Each would be a second bridge behind the same tools. Build one only when the user asks for it.
- **iPad and the web UI.** The Graphic panel's PNG is served over HTTP, so remote viewers should get it for free. Untested.
