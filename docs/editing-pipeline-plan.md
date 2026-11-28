# The rest of the AI editing pipeline

**Goal:** fill the gaps in the steps an AI editor works through (import, analyze, cut mistakes, color, B-roll, graphics, sound). These steps come from ContentCreator.com's AI Creator Course, which sells them as one flow. Main already covers most of them: the editing skills (`apps/desktop/skills/`), the library (music, sfx, graphics), `study_media`, brands, fades. This plan builds only what the agent still can't do, or can't do reliably.

## What changes

| PR | Change | Gap it closes |
|---|---|---|
| P1 `feat/find-retakes` | `find_retakes` tool: false starts and retakes from the word times, with cut edges snapped to silences | `cutting-speech` asks the agent to spot these by reading. Its own check step admits a "sorry" from a false start slips through |
| P2 `feat/captions` | `add_captions`: word-timed, animated captions in named styles, rendered as a transparent overlay and placed on the top video track | `titles-and-captions` says "You can't make them". Brand rules ask for them ("one highlighted word in yellow") |
| P3 `feat/animated-titles` | Animated titles and lower thirds through P2's overlay renderer, at any length | `add_title` has a fixed length and no animation |
| P4 `feat/turn-steps` | A progress checklist for each turn in the chat: Take stock, Plan, Rough cut, Cover, Sound, Titles, Color, Check | A long first cut is a wall of tool rows. The user can't see where it is |
| P5 `feat/compare` | A before/after slider in the preview: the AI timeline against the timeline it replaces, at the same moment | "Use as main timeline" is decided without seeing both side by side |
| P6 `feat/reframe` | `reframe` tool: a vertical (or square) copy of a timeline, zoomed to fill and panned to the subject, per shot | `short-vertical` has the agent work out ZoomX and Pan by hand for every clip |

**Left out on purpose:**
- A recipe or preset picker. The editing skills and brand rules already are the presets.
- A bundled sound-effects pack. The library has an `sfx` kind and `sound` says where effects go. A generated pack would sound cheap.
- An AI clone, voice cloning and generated footage. Those make video, they don't edit yours.

## Order and dependencies

```
main ─┬─ P1 find_retakes
      ├─ P2 captions ── P3 animated titles
      ├─ P4 turn steps
      ├─ P5 compare
      └─ P6 reframe (spike first)
```

- P1, P2, P4, P5 and P6 branch from `main` and don't depend on each other. P3 branches from P2.
- Shared files: the tool lists (`server/resolve/tools.ts` and `server/agents/linkerMcp.ts`) and the skill files. Each PR only adds entries to them, so they land in the order above and each one rebases on the one before it.
- **Waits for the operator's review before merge:** P2 (how captions look), P4 and P5 (new interactions in the chat and the preview).

## P1 find_retakes

- [ ] Depends on: main
- [ ] Files: `server/transcribe/retakes.ts` (+ test), tool registration in `server/agents/linkerMcp.ts`, `skills/cutting-speech/SKILL.md`
- [ ] Change: a pure function from the per-word transcript (and `find_silences` output) to `Retake[]`: `{ drop: {start, end}, keep: {start, end}, reason: "repeat" | "cue" | "cut-off", dropped: string, kept: string }`. It finds repeated word runs, cue phrases ("sorry", "let me say that again", "nog een keer") and sentences that stop. Edges come from the silences.
- [ ] You see: the agent calls it before a rough cut, and its note quotes each retake it dropped
- [ ] Unit: fixtures of real transcripts (English and Dutch) with known false starts. Expected ranges asserted at frame accuracy
- [ ] Live: a talking-head clip with two deliberate retakes. The rough cut keeps only the last take. `study_media` on the render shows no repeated words
- [ ] Perf: an hour of transcript runs in under 200 ms (measured, not assumed)

## P2 captions

- [ ] Depends on: main
- [ ] Files: `server/overlay/` (style registry, ASS writer, ffmpeg render), the `add_captions` tool, `skills/titles-and-captions/SKILL.md`, a caption line in the brand setup prompt
- [ ] Shape: `CaptionStyle` is a registry of named styles (`clean`, `highlight`, `pop`, `boxed`) with font, size, colors, outline, position, words per line and animation. A brand's rules can override any field. Captions are `{start, end, words: {text, start, end}[]}[]`, grouped from the word times
- [ ] Change: write the captions as ASS (karaoke tags for the highlighted word, `\t` transforms for pop-in). ffmpeg (libass) renders them to a transparent ProRes 4444 or QuickTime Animation file the size of the timeline, cached by a content hash. Import it into a "Linker - Captions" bin and place it on a new top video track, from the first caption to the last
- [ ] You see: "add captions in the highlight style" gives word-by-word captions that move with the speech, inside the phone-safe area
- [ ] Unit: ASS output for each style (golden files), grouping rules (no line over the limit, no caption across a cut)
- [ ] Live: in Resolve, `view_frames` at five word times shows the right word highlighted. A render plus `study_media` confirms the length matches
- [ ] Perf: render time for 60 s of 1080×1920 captions, baseline first. Fails above 20 s
- [ ] Check first: the ffmpeg that ships with Linker-Edit has libass on Windows, macOS and Linux

## P3 animated titles

- [ ] Depends on: P2
- [ ] Files: `server/overlay/`, an `add_animated_title` tool (or a `style` on `add_title` that routes to the overlay), `skills/titles-and-captions/SKILL.md`
- [ ] Change: lower thirds and title cards (slide, fade, typewriter) at any length, rendered by the same pipeline
- [ ] Unit: golden ASS per animation. Live: a 7-second lower third that slides in and out, checked with `view_frames` at the in, middle and out points

## P4 turn steps

- [ ] Depends on: main
- [ ] Files: `shared/` (a table from tool name to stage), the chat's turn rendering in `src/lib/components/`
- [ ] Shape: `Stage` is a fixed, ordered list. A table maps each tool to a stage (`find_silences`/`find_retakes` → Rough cut, `set_color` → Color, `add_title`/`add_captions` → Titles, `render_timeline`/`study_media` → Check…). A turn's stages are derived from its tool calls, never stored
- [ ] You see: above a turn's tool rows, a compact row of the stages the turn touched, the current one animated, each one expanding to its tool rows
- [ ] Unit: the derivation from fixture turns (`server/providers/fixtures`). Live: Playwright on a replayed first-cut turn, screenshots at desktop and phone width

## P5 compare

- [ ] Depends on: main
- [ ] Files: `src/lib/components/PreviewPanel.svelte` and a new compare view, a stills endpoint that takes two timelines and one moment
- [ ] Change: a "Compare" toggle when the AI timeline replaces one. Both stills at the playhead, with a draggable divider and arrow keys to move it
- [ ] Unit: picking the matching moment when the two timelines differ in length (by source time, not timeline frame). Live: Playwright with the fake Resolve, screenshots at desktop and phone width, plus the state where one timeline has no frame there

## P6 reframe

- [ ] Spike first: does Resolve 21's scripting API expose Smart Reframe (check with ResolveMCP's `search_scripting_api`)? Write the answer here before building
- [ ] Depends on: main
- [ ] Files: a `tool_reframe.py` script and its tool entry, `skills/video-editing/short-vertical.md`
- [ ] Change: copy the timeline into a new AI timeline at 1080×1920 (or 1080×1080), with the zoom per clip computed from the source size. Pan comes from Smart Reframe when the API has it. Otherwise it is taken from a centre the agent gives per clip. The tool returns a frame per clip so the agent can check
- [ ] Unit: zoom and pan math for 16:9, 4:3 and 4K sources. Live: a 16:9 interview reframed to 9:16 with the face inside the safe area at each clip's start and end (`view_frames`)
