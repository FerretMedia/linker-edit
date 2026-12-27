# Linker-Edit

**Open-source AI for video editing and creative work.**

Linker-Edit lets AI agents work inside real creative tools. You describe what you want, such as "cut the silences", "build a rough cut from the interview", or "lay these clips out on the beat". The agent then does the work in your actual project, where you can review, tweak and finish it like any other edit.

It isn't a new editor or a black-box render service. Your footage, project and tools stay yours. The agent is one more pair of hands in the edit.

> **Status: early.** Linker-Edit is young and changing fast. Today it connects Claude, Codex and Google Antigravity to DaVinci Resolve Studio. Expect rough edges, and please report them.

## What works today

- **Chat with Claude, Codex or Antigravity** about your open Resolve project. They read it and edit it directly with Linker-Edit's own Resolve tools, which run through the MCP server that comes with DaVinci Resolve Studio. There's nothing extra to install.
- **Change course while it works.** Send a message while the agent is busy, and it either steers the turn or waits in the queue. Steer: Claude reads it after its current step and changes course; Codex and Antigravity stop and start again with it. Your message says when the agent has read it, or that it never did, as after **Interrupt** or a restart. Queue: it waits above the composer and starts its own turn when the agent is done, one message per turn. After a restart, a turn that ended in an error, or one that couldn't start, the queue pauses until you send something. You can steer it in now, edit it, remove it or move it to the front. Settings → General → **Follow-up behavior** sets which one Enter does (Steer to begin with); Ctrl + Shift + Enter (⌘ + Shift + Enter on a Mac), or Ctrl-click (⌘-click) on the send button, does the other for that one message. **Interrupt** ends the running turn and drops steers it hasn't read; queued messages stay, and the next one starts. A message you send after Interrupt starts a turn of its own.
- **See where a long edit is.** A turn of three or more tool calls shows the stages it went through instead of its tool rows: Take stock, Plan, Rough cut, Cover, Sound, Titles, Color, Check. The stage it's in now pulses while it works, and the row stays at the top while you scroll through that turn. Click a stage for its tool calls, or the count for all of them. A training thread shows what it learns from instead: Projects, Videos, Raw footage, Notes, Rules.
- **Projects and threads.** Each Resolve project gets its own threads and edit history in the sidebar, whether it lives on this computer, on a network database or in Blackmagic Cloud.
- **Threads without a project,** as in T3 Code. A new thread asks "What should we build in *project*?"; click **or start without a project** under it, press Ctrl+Alt+N (⌥⌘N on a Mac), or click **Start without a project** before adding one. Ask questions, plan videos, write scripts, transcribe media, search your library, and study videos without Resolve, GIMP, or Figma connected. They work on every computer, whatever its roles.
- **Graphics in GIMP.** A project can also be a thumbnail or another graphic. The agent makes it in GIMP, fills in your own GIMP templates, and shows each render beside the chat as it works. A video's **Thumbnail** button starts one from stills of the video.
- **Graphic designs in Figma.** A project can also work in a Figma file, through Linker-Edit's own plugin in your Figma: no MCP quota, and the whole file.
- **Your work is safe.** The agent asks before it deletes a timeline, media, a bin or a file, says first what goes and why, and never deletes a project. Whether it changes a timeline or builds a new one next to it is the agent's call, unless [your rules](#teaching-it-a-brand) say how.
- **No Allow clicks, no surprises.** Like T3 Code, agents start with **Full access**: changes run without asking, deletions aside. The project is backed up before each turn's first change, and the edit history keeps every version. Switch to **Supervised** in the composer to Allow or Deny each change yourself.
- **You decide what becomes the real edit.** When the agent built a new version of a timeline and you're happy with it, click **Use as main timeline** in the preview. It takes your timeline's name, and your old one stays next to it as `<name> (before AI …)`.
- **Transcripts.** The agent hears what's said in your footage, in most languages, on your own GPU, with a time for every word.
- **The agent sees.** It looks at frames of your footage, and at its own timelines exactly as Resolve renders them, titles and grade included, to pick shots and check its work.
- **Your library.** Point Linker-Edit at the folders where you keep music, sound effects, logos and LUTs. The agent looks there first and brings files into the project, and you play, star and tag them on the library page.
- **Silence cutting.** It finds pauses straight from the audio, quickly and precisely, and builds a tightened timeline from what's left.
- **Delivery and exchange.** It renders timelines to files with any Resolve preset, format or size, and exports or imports OTIO, EDL, FCPXML and AAF.
- **Titles, color and selects.** It adds animated lower thirds and title cards as Resolve's own Fusion titles, so you change their words, font, colors and keyframes on the Fusion page. It applies LUTs and CDLs or copies a grade between shots, detects scene cuts, and files selects into bins with colors, flags and notes.
- **Any Fusion animation.** The agent builds Fusion comps node by node: shapes, backgrounds, particles, text animated letter by letter, logo reveals and glitches on a clip of their own, or a zoom, shake or mask reveal on one of your clips. Each is a Fusion comp you open and change on the Fusion page, its nodes named as the agent named them; nothing is rendered into a video file. An effect on a clip goes into that clip's own Fusion comp, its nodes reading the clip's picture through a `ClipIn` node; to take it off, delete `ClipIn` and the nodes after it on the Fusion page and connect `MediaIn1` to `MediaOut1`, or go back to an earlier version in the edit history. An animation on a clip of its own goes like any clip.
- **Title, caption and animation designs of its own.** The agent designs a brand's titles and captions (font, colors, accent, the highlighted word, and how they come in and go out), and saves animations it built to reuse with other values, and uses a design it saved right away, in every project on that computer. Each design is two files in Resolve's own templates folder, under `Fusion/Templates/Edit/Titles/Linker AI` (an effect for a clip under `Edit/Effects/Linker AI`): a `.setting` that Resolve lists in its Effects library after its next restart, with its main settings in the Inspector, and a `.json` the agent reads. Delete both to remove a design.
- **Edit history.** Every change to your Resolve project is saved to Git with what was asked and what changed, so you can ask the agent what it did, or to undo it.
- **Preview in the app.** Watch what the agent made beside the chat: a cut preview of it or any earlier version right away, or a full render with color and effects.
- **Live Resolve status** in the header: whether Resolve is reachable, and which project and timeline are open.
- **All your computers in one sidebar.** Like T3 Code, each project lives on one computer, and the sidebar lists the projects of all your computers together, so two threads can work on two edit machines at once. Over Linker Connect or your own Tailscale, a laptop drives the agents and Resolve on your edit machines.
- **Say what each computer is for.** Under *This computer* in Settings, General, turn on any of **Manager** (it works on your other computers), **Graphics editor** (GIMP, graphic projects, thumbnails and templates) and **Video editor** (Resolve, the speech engine and video projects). A role that's off leaves its setup out on that computer, and its projects out of the sidebar until you turn it on again; nothing is deleted. Chats work regardless of which roles are on. One always stays on. A new install is a video and graphics editor, and a computer you had said won't have Resolve becomes a manager and graphics editor. Linker-Edit never changes this itself, not even when it finds Resolve.
- **Sign in with Linker, if you like.** Your [Linker](https://linker.cool) account in the sidebar; nothing needs it.
- **Long chats stay affordable.** A context meter, compaction, chats that survive restarts, and switching agent, model and effort mid-chat.
- **Uses the subscriptions you already have.** Linker-Edit drives your logged-in `claude`, `codex` and `agy` CLIs, with no extra API keys.

## Where it's going

The goal is a single open place where AI does the tedious parts of video and creative work, so people can spend their time on the creative decisions. Directions we're exploring, in roughly this order:

- **Everyday editing chores:** silence and filler removal, rough cuts from transcripts, selects, string-outs, b-roll placement, music cut to the beat.
- **Understanding footage:** transcripts, shot detection and searchable media, so you can ask for "every shot of the beach at sunset".
- **Repeatable workflows:** save a recipe once ("podcast episode to three vertical shorts") and run it on new footage.
- **More tools:** Resolve comes first; other editors and creative apps follow where they can be scripted.

Priorities come from real use. If something here matters to you, or is missing, open an issue.

## Requirements

- **DaVinci Resolve Studio 21.1.2 or newer**, which comes with its own MCP server (`ResolveMCP`). Linker-Edit finds it in Resolve's install folder. Set Preferences → System → General → *External scripting using* to **Local**, and restart Resolve after changing it. The free edition has no MCP server.
- **Claude Code** (`claude`, logged in), **Codex** (`codex`, logged in, or `CODEX_API_KEY` set) and/or **Google Antigravity** (`agy`, installed from **Settings → Agents** or on PATH, and logged in with `agy acp --login`). **Settings → Agents** shows whether each is installed and signed in. Linker-Edit uses your sign-in, but not your own setup for coding: chats leave out your skills, your global `CLAUDE.md`, connectors such as Gmail, and for Claude your MCP servers; Antigravity runs with `--include-default-customizations=false`. Codex is told to ignore your global `AGENTS.md`, and still loads the MCP servers in its `config.toml`.
- **[Git](https://git-scm.com)**, for the edit history.
- **[GIMP](https://www.gimp.org/downloads/) 3.2 or newer**, only for graphic projects. On Linux, Linker-Edit finds the one your distribution's package puts on your `PATH`.
- **[Figma desktop](https://www.figma.com/downloads/)**, only for graphic design projects, on the same computer.

## Install

Download the installer for your computer from the [latest release](https://github.com/FerretMedia/linker-edit/releases/latest):

| | |
| --- | --- |
| Windows | `Linker-Edit-<version>-win-x64.exe` |
| macOS, Apple silicon | `Linker-Edit-<version>-mac-arm64.dmg` |
| macOS, Intel | `Linker-Edit-<version>-mac-x64.dmg` |
| Linux | `Linker-Edit-<version>-linux-x86_64.AppImage` |

The builds aren't signed yet, so the first launch needs one extra step:

- **Windows**: SmartScreen says it protected your PC. Click *More info* → *Run anyway*.
- **macOS**: drag Linker-Edit into Applications, where it can update itself, and open it once, then System Settings → Privacy & Security → *Open Anyway*.
- **Linux**: `chmod +x` the AppImage, then run it.

Linker-Edit comes on two channels, like T3 Code. **Stable** releases are numbered, like 0.7.0, and are what the latest release has. **Nightly** is built from the newest code each night it changed and named by its day, like Nightly 2026.12.12: newer features, and more likely to break. The app keeps to the channel you installed: a stable app updates to the next stable release, a nightly to the next nightly. To switch, choose **Settings → About & updates → Update channel**: it looks for that channel's newest release right away and updates to it, even when that's an older version, such as from a nightly back to the last stable release. You can also download a nightly from the [releases](https://github.com/FerretMedia/linker-edit/releases), marked *Pre-release*. Apps from before there were channels, named by their day (2026.12.06 and earlier), don't update to these by themselves: download the latest release once.

Start Resolve, check that the Resolve status in the sidebar is green, then ask away. A good first prompt is "Describe the open project and its timelines".

The app looks for a new version a few seconds after it starts and then every hour. The round button at the bottom right of the sidebar shows how that's going: click it to look now, and hover it for what's new. It downloads a new version by itself, with a ring around the button filling as it goes, and then a click on the button restarts into it (*Restart to update*). If an agent is still working in Resolve, it restarts once the turn is done instead of stopping it halfway through an edit; click the button again to cancel. On a touch screen, such as a tablet over remote access, a tap on the button opens what's new first, and only *Restart to update* or *Not now* in it restarts or cancels. Quitting the app installs a downloaded update too. On a Mac this needs Linker-Edit in your Applications folder, or another folder you can change: opened from the disk image or straight from Downloads, the button opens the new download instead, to drag into Applications. Your projects, history and settings stay in `~/LinkerEdit`.

### Or run it with Node.js

With **Node.js 24+**:

```sh
npx linker-edit@latest
```

Linker-Edit opens in its own window. Closing the window stops it; `npx linker-edit@latest --browser` opens it in your browser at http://127.0.0.1:4317 instead. When a new version is out, a round button appears at the bottom right of the sidebar; click it for what to do: stop Linker-Edit (Ctrl+C) and run `npx linker-edit@latest` again. For the nightly, run `npx linker-edit@nightly`.

## Configuration

**Settings** (the gear at the bottom of the sidebar, or Ctrl+, / ⌘,) has what you change day to day: your agents, approvals, the agent new threads start with, the mode and theme, what this computer is for, how the sidebar groups and settles threads, Resolve and the speech engine on a video editor, remote access, your Linker and Google Drive accounts, and updates. It also shows where Linker-Edit keeps its files. **Appearance** has the **Mode** (System, Light or Dark) and the **Theme**: T3 Code's own look or its T3 Chat, Grove, Ocean, Ember and Iris themes. Each theme has a light and a dark side, and the mode picks one. Both are kept per window, so each of your computers can have its own. **Agents** lists Claude, Codex and Antigravity with the version of each and who it's signed in as, checked when Linker-Edit starts, every 10 minutes and with **Check again**. Claude and Codex come with Linker-Edit; Antigravity can be installed, updated, reinstalled, or removed with one click in **Settings → Agents** (or used from PATH as `agy` or via `antigravity` in `linker-edit.config.json`). One that's signed out shows the command to run in a terminal (`claude auth login`, `codex login` or `agy acp --login`), and for Claude and Codex the same command with the full path of the copy Linker-Edit runs, for a computer without `claude` or `codex` on PATH; until you do, its threads can't send. Pick an agent to set the **Model** and **Effort** its new threads start with, from the models its CLI lists in the same check, which costs nothing. Antigravity lists its models once it's signed in. Switch a model off under **Models in the picker** to leave it out of the composer's model picker; the one new threads start with always stays, and a thread already on a hidden model keeps it. Star a model in the composer's model picker, with the star on its row, to list it under **Favorites**, the star at the top of the picker's side rail; it moves to the top of its agent's list too, and the stars are kept across restarts. The picker opens on **Favorites** once you have some. **New threads → Start with** picks the agent, shown with that model and effort. Turn an agent off and it can't be picked, and threads already on it can't send until you switch them or turn it back on; one installed agent always stays on. **Computers and storage** lists every one of your computers with a bar per disk and the space each project takes there, largest first. A computer that's offline shows what it measured last, greyed, with when. Each computer has its own settings: with more than one, choose the computer at the top of the settings list. It starts on the computer of the thread you have open.

The defaults work for a standard install. To change where things go, create `~/LinkerEdit/linker-edit.config.json` (see `linker-edit.config.example.json`):

| Key | Default |
|---|---|
| `projectsDir` | `~/LinkerEdit/projects`, where new projects get their folders |
| `workspaceDir` | `~/LinkerEdit/workspace`, the working folder from before projects; if you have one, it becomes your first project |
| `previewDir` | `~/LinkerEdit/previews`, where preview renders go |
| `resolveMcp` | found in Resolve's install folder: the path of Resolve's `ResolveMCP` program, for an install Linker-Edit doesn't find |
| `port` | `4317` |
| `autoCompactWindow` | unset: Claude Code decides. Tokens at which Claude compacts the chat by itself, from `100000` to `1000000` |
| `transcriptsDir` | `~/LinkerEdit/transcripts` |
| `toolsDir` | `~/LinkerEdit/tools`, the speech engine, its models, and managed agents |
| `tailscalePort` | `8443`, the HTTPS port remote access uses on your tailnet |
| `whisperCli` | unset: Linker-Edit downloads whisper.cpp on Windows; on Linux and macOS it looks on PATH, then downloads it |
| `linkerAuthServer` | `https://clerk.linker.cool`, Linker's sign-in; another one for testing against staging |
| `linkerAppUrl` | `https://app.linker.cool`, Linker's dashboard and API |
| `linkerClientId` | unset: Linker-Edit's own OAuth app in Linker's Clerk (`okxg8tSdwQEu1rbv`). With another `linkerAuthServer`, the client Linker publishes at `app.linker.cool/oauth/linker-edit.json` |
| `cloudflared` | unset: Linker Connect uses a `cloudflared` on PATH, or downloads its pinned release into `toolsDir` |
| `antigravity` | unset: Linker-Edit looks for a managed copy in `toolsDir`, then `agy` or `antigravity` on PATH |

## Development

```sh
npm install
npm run dev
```

Open http://localhost:5317, or run `npm run dev:desktop` to get the app window as well. `npm run build && npm start` serves the built app from http://127.0.0.1:4317 instead. Releases are described in [RELEASING.md](RELEASING.md).

### Repo layout

The repository is an npm workspaces monorepo. Run `npm install` and the `npm run` commands from its root; they forward to the app, except `npm test`, `npm run typecheck` and `npm run check`, which run in every workspace.

- `apps/desktop`: the app, published to npm as `linker-edit`: the Node server (`server/`), the UI (`src/`), the Electron window (`desktop/`), their tests and build scripts. Its commands run in this folder, so a relative path you give them, like `LINKER_EDIT_REPLAY` below, is from here.
- `apps/ipad`: the native iPad app (SwiftUI), a remote for the desktop app on your edit computer. It isn't released yet; see [its README](apps/ipad/README.md). It builds only on macOS, so pull requests that change it are built and tested on GitHub's Mac runners.
- `packages/`: libraries the apps share, each a workspace with its own `package.json`.
  - `packages/drp` (`@linker-edit/drp`): reads and patches DaVinci Resolve `.drp` project and `.drt` timeline files without Resolve. See [its README](packages/drp/README.md).
  - `packages/figma-mcp` (`@linker-edit/figma-mcp`): the Figma tools and plugin the app's graphic design projects use, and `figma-mcp`, the same tools as an MCP server of their own. See [its README](packages/figma-mcp/README.md).
  - `packages/gimp-mcp` (`@linker-edit/gimp-mcp`): the GIMP graphic tools the app's graphic projects use, and `gimp-mcp`, the same tools as an MCP server of their own. See [its README](packages/gimp-mcp/README.md).
  - `packages/resolve-mcp` (`@linker-edit/resolve-mcp`): the connection to Resolve, the Resolve tools and the Python scripts they run in Resolve, which the app bundles, and `resolve-mcp`, the same tools as an MCP server of their own. See [its README](packages/resolve-mcp/README.md).
- `docs/`: plans.

## How approvals work

Like T3 Code, there are two modes, switched in the composer. **Full access** (the default) runs every allowed change without asking: Claude runs with `bypassPermissions`, Codex without a sandbox, and Antigravity allows tool calls automatically. **Supervised** shows Allow/Deny before each change (and before Antigravity's shell commands and file edits), and keeps Codex sandboxed to the project's folder. The mode you pick is kept across restarts, in `~/LinkerEdit/settings.json`. What Linker-Edit refuses, it refuses in both modes, and a deletion asks in both, so full access never means anything goes.

Two things keep full access safe:
- **Backups.** Before the first change to Resolve in each turn, Linker-Edit saves the project and exports it as a `.drp` file into `backups/` in the project's folder (the newest 30 are kept). If that fails, the change doesn't run. Restore one with **File → Import Project** in Resolve.
- **You apply.** When an agent builds a new version of a timeline, a copy of it (`duplicate_timeline`) or a new one that says which it replaces (`create_timeline` with `replaces`), only you make that version the main one, with **Use as main timeline** in the preview panel (it asks once more). Nothing is overwritten: your timeline is renamed `<name> (before AI <date>)` and the new version takes its name. Agents have no tool for this.

Agents work in Resolve with Linker-Edit's own tools, in its `linker` MCP server. Each tool either reads the project or changes it:

- **Reads** run straight away:
  - `start_resolve`, which starts Resolve when it isn't running and opens the thread's own project (a setup thread's opens none); see [Starting Resolve](#projects-and-threads);
  - `list_projects`, `visit_project` and `end_visit`, to look at your other projects, in Linker-Edit or in the library Resolve has open;
  - looking at the project: `resolve_context`, `list_timelines`, `get_timeline`, `list_media`, `get_clip_properties`, `get_transcription`, `render_options`, and `study_timeline`, which works out how a timeline is cut: its pace, jump cuts, punch-ins, speed changes, B-roll, titles and J and L cuts;
  - looking at footage: `view_frames`, which moves Resolve's playhead and puts it back, and `find_silences`;
  - `export_timeline`, which only writes a file into the project folder;
  - `save_design`, which only writes a design into Resolve's titles or effects folder;
  - `set_current_timeline`, which only changes which timeline Resolve shows;
  - `library_search`, which only looks in your library;
  - `read_skill`, which only reads [skills](#skills);
  - `transcribe`, `study_media`, `compare_cut` and `find_retakes`, which only measure and transcribe media files.
- **Changes** run straight away with full access, and show Allow/Deny in Supervised mode, for Claude, Codex and Antigravity alike.
  - Timelines: `create_timeline`, `duplicate_timeline`, `import_timeline`, `restore_timeline`, and `reframe`, which makes a vertical or square copy with each shot zoomed and moved to its subject.
  - Editing a timeline: `add_clips`, `remove_clips`, `set_clip_properties`, `add_markers`, `remove_markers`, `set_tracks`, `add_title`, `add_animated_title`, `add_fusion`, `add_captions`, `set_color`, `detect_scene_cuts`. `add_captions` makes Resolve's own subtitles, and in a design also adds each caption as a Fusion title, the word being said highlighted. `add_clips` also puts a subtitle file on a subtitle track at the frame asked, and `remove_clips` takes subtitles off. `add_fusion` puts a Fusion comp on a clip of its own or into one of the timeline's clips. Text and animation in the picture are always Resolve's own titles, Fusion comps and subtitles, never rendered into a video or image file.
  - The media pool: `import_media`, `library_import`, `organize_media`, `transcribe_in_resolve`.
  - `render_timeline`, which puts Resolve's timeline, page and render settings back afterwards. Given a loudness target, such as -14 LUFS and -1 dBTP, it brings the rendered file's sound to it with ffmpeg, limiting peaks where it must, since Resolve can't; the picture is copied untouched.
- **Changes to a brief always ask**, with full access too: new rules for a brand, sub-brand or series (`save_brief`) and a lesson from your feedback (`add_lesson`) steer every later edit, so you accept or decline each. The agent's own notes on an example video (`save_example`) don't ask. See [Teaching it a brand](#teaching-it-a-brand).
- **Questions.** Claude can ask you questions in the chat, in both modes: pick an answer, type your own, or dismiss them. Codex and Antigravity can't.
- **Reading the edit history** (`git log`, `git show`, `git diff`, `git status`) runs straight away. Claude's and Antigravity's other file edits and commands ask only in Supervised mode; Codex's shell commands and file edits run without a sandbox with full access, and sandboxed to the project's folder in Supervised mode.
- **Deleting files asks**, with full access too: a Claude or Antigravity shell command with `rm`, `rmdir`, `unlink`, `del`, `Remove-Item`, `git clean`, or `find … -delete`. Codex's shell has no hook, so with full access its deletions run unchecked; its instructions tell it to ask in the chat first.

The rules are built into the tools, not only into the agent's instructions:
- none of them deletes media, bins or projects;
- an agent only ever changes its own thread's project. Others it can visit, read only; see [Projects and threads](#projects-and-threads).

Claude also gets Resolve's own MCP server:
- **Its scripting API and docs**, to look things up. These run straight away.
- **Its `run_script` tool**, as an escape hatch for what Linker-Edit's tools can't do yet. The project is backed up first. With full access a script runs straight away; in Supervised mode it shows Allow/Deny with the full script.
- **Deletions ask, in both modes:** a script that deletes media, bins, timelines, render jobs or render presets, or replaces a clip's media, shows Allow/Deny with the script, with full access too, and the card says it deletes. The agent says in the chat first what goes and why, and doesn't try another way when you deny it.
- **Refused outright, in both modes:** scripts that open, close, create, delete or switch projects or databases, and scripts that use `getattr`, `eval`, `exec`, `compile` or `__import__`, so these checks can't be dodged.

These checks run in a hook that Claude's `bypassPermissions` doesn't skip. Codex gets only Resolve's read-only docs tools, and Antigravity gets only Linker-Edit's own `linker` tools, because neither has a hook to check a script or back the project up first. No agent gets Resolve's `run_script_unsafe` tool, its `launch_resolve` tool (`start_resolve` replaces it), or its tools for deleting LUTs.

Signed in with Linker, Claude and Codex also get Linker's own tools, from `mcp.linker.cool`, in a `linker_cool` MCP server. They work on your Linker page, links, look, clients and numbers. Linker-Edit passes each call on with your sign-in. Tools Linker marks as read-only run straight away. Changes run straight away with full access and show Allow/Deny in Supervised mode. Your Linker plan and Linker's AI connector switch decide what answers. Signed out, the agents get no Linker tools.

## Projects and threads

A **project** is one Resolve project with its own folder: its edit history, `PROJECT.md` (what this video is, kept by the agent), exports, and its **threads**. A project can also be a graphic made in GIMP; see [Graphics in GIMP](#graphics-in-gimp). A thread is one chat with an agent. Start a new one with the pen icon at the top of the sidebar or Ctrl+N (⌘N on a Mac), in the project you're in; the project's name in "What should we build in …?" picks another, and what you've typed goes with it; rename, archive or delete one with a right-click.

The sidebar lists every project's threads together, like T3 Code: **pinned** threads on top, then the **active** ones, newest first. At the bottom are shelves you open and close: **Working** (turns running now; a thread that finishes or asks for an approval goes back to the top), **Snoozed** and **Settled**. Hover a thread to **Settle** it when you're done with it, or to snooze it; the open thread then moves on to the next one. Threads with no activity for a week settle by themselves (Settings → Sidebar: turn it off or pick 1 to 90 days), and writing in a settled thread brings it back. The folder button next to Search lists one project's threads: click a project, Shift+click to add another, **All projects** to list them all again. It also has **Add project**, and each project's pin, settings and right-click menu. Prefer a folder per project? Turn on **Group threads into project folders** in Settings.

**Threads without a project.** Click **or start without a project** on a new thread, press Ctrl+Alt+N (⌥⌘N on a Mac), or click **Start without a project** on the empty screen. Its **No project** picker moves it to a project, with what you've typed. A thread without a project connects to no editing program, so it never claims or waits for Resolve and can run alongside an editing turn. Its agent answers questions, plans videos and graphics, writes scripts and titles, reads and writes files in its own folder, and uses the tools that need no program (`transcribe`, `library_search`, `study_media`, `compare_cut`, `find_retakes`, and `read_skill`). They appear in the sidebar shelves labelled **No project**, and under a **No project** group when **Group threads into project folders** is on. They stay on the computer where you start them. They have no project settings, edit history, or project library, and they do not move to a brand or Google Drive. Right-click one to rename, settle, snooze, archive, or delete it. To edit in Resolve or design in GIMP or Figma, add a project with **Add project**.

Resolve has one project open at a time, so Linker-Edit follows it:

- A thread only changes its own project. When Resolve has another one open, sending a message saves that one and opens the thread's project, and **Open it again** brings the other one back. **Open in Resolve** switches without a message. A Blackmagic Cloud project you open in Resolve yourself.
- **You're asked first when you may be working in the open project.** Resolve doesn't say whether a project was changed, so Linker-Edit watches it: when the page, the playhead, the timeline or its clips changed in the last 15 minutes, or the project was just opened, you get **Save and switch** or **Not now**. In Supervised mode you're always asked. What it can't see are changes that leave those alone, such as a grade.
- It never leaves a project that is rendering, or one with work in it that was never saved.
- One thread works in Resolve at a time. The others wait until it's done.
- When Resolve has a project open that isn't in Linker-Edit yet, the sidebar offers to add it.

**Starting Resolve:**

Resolve doesn't have to be running when you send a message. When the task needs it, Claude, Codex or Antigravity starts it on the edit computer with `start_resolve`, waits until it's ready (up to a few minutes), and opens the thread's project. Closing Linker-Edit leaves Resolve running.

- With another project open, the same questions are asked as when you send a message.
- A Blackmagic Cloud project you open in Resolve yourself after it has started. A project with no Resolve project has none to open: link one in **Project settings**, or add the Resolve project with **Add project**, which gives it a folder of its own.
- A setup thread has no project of its own, so it only starts Resolve, to list the projects in its library.
- If you stop the turn, Resolve still finishes starting.

**Open in Resolve** starts Resolve too.

**Export to project folder**, in a project's menu in the sidebar, exports its Resolve project with its stills and LUTs to `<name>.drp` in the project's folder, in place of the last export. It starts Resolve when it isn't running, and saves the project first when it's open. A failed export leaves the last one in place. A project on Google Drive exports only on the computer editing it, once Resolve there has the newest version. A Blackmagic Cloud project you export in Resolve yourself.

**Looking at another project:** say "use the same intro as in Promo", and the agent visits that project: Resolve saves yours, opens the other, and the agent reads its timelines, media and frames. Every change is refused there, including scripts. After that, or when the turn ends or you stop it, Resolve goes back to your project. It visits projects you've added to Linker-Edit and the other projects in the local or network library Resolve has open, without adding or linking them, and neither to nor from a Blackmagic Cloud project: Linker-Edit doesn't list or open those. To take something along, it exports a timeline there and imports it in your project.

**Adding a project** (**Add project** in the folder button's menu). With more than one computer, first choose the one the project is on: its threads run there, with that computer's Resolve. Then:

- **New:** a new, empty project. Resolve starts when it isn't running, saves and closes the project it has open, and makes the new one in the database it has open, local or network. Agents can't make projects, and in Blackmagic Cloud you make it yourself.
- **Open in Resolve:** the project Resolve has open now. For a Blackmagic Cloud project, open it in Resolve's Project Manager yourself and add it here: [Blackmagic Cloud's terms](https://static.cloud.blackmagicdesign.com/html/terms) don't allow scripts to use the service, so Linker-Edit never opens, creates, uploads or syncs cloud projects.
- **Resolve projects:** any project in the database Resolve has open, local or network (PostgreSQL). To add one from another database, switch to that database in Resolve's Project Manager first.
- **Folder:** a project folder from another computer, such as a teammate's edit history you cloned.
- **Graphic** or **Graphic design**, at the top: a graphic made in GIMP or in Figma instead of a video; see [Graphics in GIMP](#graphics-in-gimp) and [Graphic designs in Figma](#graphic-designs-in-figma).

Every project but one from **Folder** gets a folder of its own, named after it, in its **Location**: the [project location](#teaching-it-a-brand) of the brand, sub-brand or series you put it in, or the computer's projects folder for one in none, unless you pick another. Picking a project in **Open in Resolve** or **Resolve projects** goes on to its location, and **Create** adds it. **Add …, open in Resolve** at the top of the sidebar goes there too.

Folder fields list the folders as you type, like T3 Code's **Add project**. Use ↑/↓ to choose a folder, and Enter or Tab to open it. Enter with no folder chosen picks the path you typed. Project folders are marked **Linker-Edit project**. A folder that takes over a second to answer, such as a sleeping network drive, is listed without its mark, and with several of those the other folders can miss theirs too: open one to see whether it's a project. The folders listed are on the project's computer, even when you use it from another one. For a project on the computer in front of you, **Browse…** in the desktop app also opens the system's folder dialog.

A Resolve project gets its project folder when you add it, and a message never links a project to whatever Resolve has open. When Resolve has a project open that isn't in Linker-Edit yet, the chat says so and offers **Add …**, which goes on to its location like the sidebar's. To link a project to another Resolve project later, such as one you imported again, open that one in Resolve and use **Project settings**. Projects stay linked when you rename them in Resolve.

A file field, such as the GIMP file a graphic starts from, works the same, and also lists the files it takes.

Each project folder has a `linker-edit.json` that says which Resolve project it belongs to. It's committed with the edit history, so a teammate who clones it gets the link. What differs per computer, such as the database name and the cloud media folder, stays in `.linker-edit/local.json`, which Git ignores. Removing a project from Linker-Edit keeps its folder.

## Graphics in GIMP

A project can be a **graphic** instead of a video: a YouTube thumbnail, a social post or a banner, made in GIMP 3.2 or newer by its agent. In **Add project**, choose **Graphic**, name it, and start from one of your [templates](#templates), from a size (YouTube thumbnail 1280×720, square 1080×1080, portrait 1080×1350, story 1080×1920), or from **a GIMP file** anywhere on the computer. A template or file is copied into the project's `graphics/` folder and stays as it is. A blank graphic is made in GIMP, so it needs GIMP installed.

- The agent works with Linker-Edit's own GIMP tools, in a GIMP it starts in the background without a window. It reads the layers first, changes the words in text layers, puts photos into slot layers named like `{photo}`, adds text and shapes, renders to look at its work, and exports. It gets none of the Resolve tools, and a graphic thread never waits for Resolve: it runs while another thread edits a video.
- **The Graphic panel** shows the agent's latest render, and the next one as soon as it's made. `graphics/<name>.xcf` is the GIMP file, `renders/` holds the latest look at each graphic, and `exports/` the files to upload.
- **Open in GIMP** opens the graphic in your own GIMP, on the computer it's on, to finish it by hand. When you save there, the agent loads your version before its next step. GIMP doesn't load a file again by itself, though: when the agent or a restore changes a graphic after you opened it, the panel says so. Use **File → Revert** in GIMP, or open it again from the panel, before you save there, or your save undoes that change.
- **History** lists a version of the graphics after each turn that changed them, and one for what you saved in GIMP before the next turn, each with its render. **Restore** puts a version back as a new version, so restoring the one before it undoes the restore. It waits while the agent works. The versions are Git commits of `graphics/` and `renders/` in the project's folder.
- In a graphic project, the status at the bottom of the sidebar is GIMP's instead of Resolve's, with a link to gimp.org when it isn't installed. Click it to look for GIMP again.
- In Supervised mode each change to a graphic shows Allow/Deny.
- **Without Linker-Edit**, Claude Code, Codex, T3 Code or another AI app can use the same GIMP tools through `gimp-mcp`, an MCP server of their own that works in a folder of graphics. [FerretMedia/gimp-mcp](https://github.com/FerretMedia/gimp-mcp) says how to install it.

### Templates

A template is a GIMP file of yours that graphics start from: its text layers hold the words to change, and layers named like `{photo}` are slots for pictures. **Your own** templates, at the top of the **Brands** page, are for every graphic. Each brand, sub-brand and series has its own **Templates** too, and a project gets them stacked like skills: Your own, then its brand's, sub-brand's and series'. A template of the same name further down takes the place of the one above.

- **Add one** by dropping GIMP files (`.xcf`) on a Templates list, or with **Add templates**. Each is copied in, and your file stays where it is. One with the name of a template that's there replaces it once you agree. They're kept in `templates/` next to your settings (`~/LinkerEdit/templates/`), and in each brand's, sub-brand's or series' `collections/<name>/templates/`.
- Each template shows a **preview** GIMP renders, kept in `.previews/` next to it and made again when the file changes. A file GIMP can't open says so in place of its size. Without GIMP there are no previews, but the templates still work.
- In **Add project**, the Graphic form shows the templates of the brand or series you pick, with their previews, above the sizes. The agent finds them too: `list_templates` gives it each one's size, layers and preview, and it starts a graphic from one by name.
- **Edit** on a template opens the template itself as a graphic project, `<name> template`, in its brand, sub-brand or series. There the agent's changes and your saves in **Open in GIMP** go into the template, not a copy, and it can't make other graphics. Before each turn there, and before Open in GIMP, Linker-Edit copies the template into the project's `backups/` folder, unless it's unchanged since the last copy. The Graphic panel lists these **earlier versions**; **Put back** restores one, after copying the template as it is, so putting back can be undone too.
- **Remove** deletes a template's file from the list's folder. Graphics already made from it keep their copy.

### A video's thumbnail

**Thumbnail**, at the top of a video project, starts its YouTube thumbnail in one click. Linker-Edit takes 6 stills of the video in Resolve and makes a graphic project, `<video> thumbnail`, in the video's brand, sub-brand or series, with the stills in its `stills/` folder. Its agent starts at once, with the video's title and the stills.

- The stills are spread evenly over the video's main timeline. That's the timeline open in Resolve or, when the open one is an agent's new version of another timeline, that other timeline. Taking them holds Resolve for a few seconds, like a preview render, so it waits until no thread is working in Resolve. Resolve's timeline, playhead and page are put back after.
- The video has to be open in Resolve. When it isn't, or Resolve isn't running, nothing is made and Linker-Edit says what to open. A graphic's agent can't reach Resolve to take the stills later.
- It starts from the template with "thumbnail" in its name, from the most specific folder that has one: the series', sub-brand's, brand's, then Your own. Without one, it starts from a blank 1280×720 graphic.
- The title is the heading of the video's `PROJECT.md`, which **New video** writes from its brief, or else the project's name.

## Graphic designs in Figma

A project can be a **graphic design**: a thumbnail, a social post or a banner that its agent makes in one of your Figma files. The file stays in Figma. The agent changes it through Linker-Edit's own Figma plugin in your Figma desktop app, so it has no MCP quota and reaches the whole file.

- **Import the plugin once.** In Figma desktop, on the computer Linker-Edit runs on, open any design file and choose Plugins → Development → Import plugin from manifest…, then pick `manifest.json` in the folder **Settings → Figma** shows (`~/LinkerEdit/figma-plugin/`). Linker-Edit writes that folder each time it starts, with its port and a key only this computer knows, so a new release needs no new import.
- **Run it in a file**: Plugins → Development → Linker-Edit. It stays on, out of sight, while the file is open, and connects again when Linker-Edit restarts. Settings → Figma lists the files it runs in.
- In **Add project**, choose **Graphic design** and name it. It works in the file you pick there, or else in the next file you run the plugin in that no other project works in. **Project settings** changes the file.
- The agent has the graphic tools of a GIMP project, on frames of the file's current page: it reads the layers, changes text, puts photos into `{photo}` slots, adds text and shapes, renders to look at its work, and exports PNG or JPG to the project's `exports/`. For the rest of Figma, such as components, variables, auto layout and other pages, it runs a short plugin script (`figma_run`). Each change is a step of Figma's own undo, and Figma's version history keeps the file's versions.
- **The Graphic panel** shows the agent's latest render, from `renders/`. **Open in Figma** opens the file when Figma gave the plugin its address.
- The status at the bottom of the sidebar says whether the plugin runs in the project's file; click it for Settings → Figma. A graphic design thread never waits for Resolve, and in Supervised mode each change, `figma_run` included, shows Allow/Deny.
- **Without Linker-Edit**, Claude Code, Codex, T3 Code or another AI app can use the same Figma tools through `figma-mcp`, an MCP server of their own with a plugin of its own. [FerretMedia/figma-mcp](https://github.com/FerretMedia/figma-mcp) says how to install it.

## Edit history

Each project folder is a Git repository. Linker-Edit saves the open Resolve project in it:

- **After every turn in which the agent changed Resolve.** The commit is authored by Claude, Codex or Antigravity and holds your prompt, the Resolve actions and a summary such as `"Rough cut": 3 clips removed, length 4:02 → 3:41`.
- **Before every turn, if you changed something in Resolve yourself.** The agent can tell your edits from its own. In a Blackmagic Cloud project, these saves are labelled as changes made outside Linker-Edit, since a collaborator may have made them.

Each timeline is a folder under `resolve/<project>/` with `cuts.json`, `audio.json`, `markers.json` and `metadata.json`, one clip per line, so `git log -p` reads like an edit decision list. Media is never stored.

**History** in the right panel (the panel button at the top right) lists the project's saves, newest first, with what changed per timeline; saves made in the open thread are marked. **Restore** on a save writes the undo request, naming its timelines, into the composer for you to send.

Ask "what did you change?" or "undo the last change". The agent reads this history and rebuilds the earlier version with the `restore_timeline` tool, in one step: a new `<name> (restored …)` timeline with the saved size, frame rate, clips on their tracks, clip settings, disabled clips and markers. When the saved timeline still exists, the restored one can replace it with **Use as main timeline**. It never edits or deletes a timeline to undo. Color grades, effects, titles and generators aren't saved yet; the tool lists what it left out.

You can share the history like any Git repository (`git remote add`, `git push`), but merging two people's histories back into Resolve isn't supported yet.

## Long chats

Everything said and every Resolve result stays in the agent's context for the rest of a chat, and each turn rereads it. Linker-Edit keeps that in check:

- **Context meter.** With Claude, the ring next to the send button shows how full the context is. Click it for the token count and **Compact now**, which replaces the chat so far with a summary. You can keep chatting afterwards.
- **Compact on return.** Claude keeps a recent chat cached for about an hour on a subscription (5 minutes with an API key). If you come back to a chat over 200,000 tokens after that, a **Compact** chip shows next to the send button: sending then summarizes the chat first, so all of it isn't reread at full price. Click the chip to switch to **Full** and send with the whole chat.
- **Long Resolve results are shortened.** A Resolve result over about 5,000 tokens, such as every item on a long timeline, has its lists cut down before the agent reads it. The agent is told to ask for a narrower part if it needs more.
- **Threads survive restarts.** Each thread is kept in `.linker-edit/threads/` in its project folder, which Git ignores, and the agent continues the same conversation. If it can't (say Claude's session was deleted), it starts a new one with a summary of the chat. A chat whose file is damaged or gone says so when you open it, and Linker-Edit leaves the file alone.
- **A dead connection is replaced.** When you change networks or a laptop wakes up, the window can sit on a connection that no longer carries anything. It notices within about 20 seconds, or 11 after you send something, and connects again. A message that didn't arrive goes back in the composer, before anything you typed since, and is never sent twice. A computer on an older version doesn't have this yet, nor does the iPad app.
- **A long chat opens at its end.** Only its newest part is sent to the window, so it opens quickly on a slow connection and comes back quickly after a dropped one. **Show earlier**, at the top, gets the part before it.
- **Switching agent keeps the chat.** The new agent gets a short summary of it with your next message: what was asked, what was said, and what changed in Resolve. It doesn't get the other agent's full context. It starts on the model and effort set for it in Settings → Agents.
- **Claude waits for your next message.** After a turn, Linker-Edit already starts Claude Code for the next one, so your message reaches Claude sooner. A waiting Claude Code does nothing but uses about 240 MB of memory. It ends after 5 minutes, and at most two wait at once across all your threads. Codex still starts with each message.
- **Antigravity stays on between messages.** At most two threads keep it running, each for up to 30 minutes after its last turn, or longer while a command it started in the background still runs. Your next message in any other thread starts it again and continues the same conversation. Archiving or deleting a thread, or switching its agent, ends its Antigravity, background commands included.
- **Each thread has its own model and effort.** One button in the composer opens the model picker, as in T3 Code: a side rail with **Favorites** and each agent, a search across every agent's models, and the model's effort beside the list. The effort is how long the model thinks (Claude's effort, Codex's reasoning effort, Antigravity's thought level). Picking a model moves you to its effort levels, and the picker stays open until you press Escape or click outside it. An agent that's off, not installed or still installing shows dimmed in the rail, with the reason. More thinking is slower and uses more of your plan. A change applies from your next message, in the same conversation. A model the CLI no longer lists still shows, and still runs, in a thread that has it.

Codex and Antigravity have no context meter or compaction here: neither reports how full the context is or runs `/compact`.

## Usage

**Usage** (the chart icon at the bottom of the sidebar, or Ctrl+U / ⌘U) shows what Claude Code and Codex used on the computer of the thread you have open, as in T3 Code. It counts every session of theirs on that computer, Linker-Edit's own chats and any you ran elsewhere, from the transcripts they keep in `~/.claude/projects` and `~/.codex/sessions` (or `CLAUDE_CONFIG_DIR` and `CODEX_HOME`).

- **Cost** and **Tokens** show the past 24 hours or 7, 30 or 90 days: the total, each agent's share, a chart per day or hour, the token mix and a table by model or by day. Cost is what the same tokens would cost on the API, from [LiteLLM's public price list](https://github.com/BerriAI/litellm), not your subscription bill. A model the list doesn't know shows as **Unpriced**.
- **Limits** shows how much of your Claude and ChatGPT plan's session and weekly allowance is left, and when it resets. The line in each bar is where even spending would be. Reading them sends no prompt, so it costs nothing; an API key has no limits to show.
- **The filter** after the computer's name hides Claude or Codex.
- **Keys** on the page: C, T and L switch between Cost, Tokens and Limits, Ctrl+Shift+1 to 4 (⌘⇧1 to 4) pick the period, and Esc closes it.

Unlike T3 Code, it covers one computer at a time, and there's no per-model detail or custom price list.

## Preview

The panel button at the top right opens the right panel beside the chat, with a tab for each of the project's panels: Preview, History and Project file for a video, Graphic and History for a graphic. It opens again on the tab you left.

**Preview** in the right panel plays a timeline beside the chat, in two ways:

- **Cut preview** starts right away. It plays your media straight from disk, following the cuts, with zoom, position and opacity. Color, effects, transitions and titles only show in a render, and formats browsers can't decode (ProRes, BRAW and similar) show as a placeholder. It also plays earlier versions: **Play** on a timeline in the history opens it as it was in that save.
- **Full render** has Resolve render the exact picture as a small MP4, and the player switches to it at the same spot. While it renders, Resolve switches to that timeline and the Deliver page, then puts your timeline, page and render settings back. The agent waits until the render is done, and you can stop it. Only the timeline as it is in Resolve now can be rendered.

Keys: Space play or pause, ← → one frame (Shift: one second), ↑ ↓ previous or next cut, F full screen, M mute.

**Give feedback at this moment** starts a message with where the playhead is ("At 0:14 (frame 336) in …"), so the agent knows which spot you mean.

## Teaching it a brand

A **brand** is an org you're in on Linker: sign in with Linker and each of your orgs shows as a brand. Inside a brand you make **sub-brands**, such as a channel with its own audience, and **series**, the formats, such as a weekly vlog or reels. A series goes in the brand or in one of its sub-brands. Each has rules, kept in a `SKILL.md` file, that the agent follows in every project in it, brand first. You can write them yourself, or train the agent on videos and Resolve projects you've finished, and it proposes them. The aim: you give it footage, it makes the first cut, and you only give feedback on the video.

The **Brands** button next to Settings, at the foot of the sidebar, opens every brand with its sub-brands, series and projects, where you make, rename, move and delete sub-brands and series and write their rules. **Add project** asks for a brand, then a sub-brand or series in it. Each one says how far it is trained: not trained, in training, or trained on how many examples. Workspaces from an earlier version are listed under **Not in a brand** until you move them into one. A brand whose org you left on Linker is greyed and takes nothing new.

Each one has a **Project location**, where its new projects get their folder on this computer. Unless you pick one, it's a folder named after it in the location of what it's in, starting from the computer's projects folder: a project in the series Weekly, in the sub-brand Shorts of Ferret Media, goes in `projects/Ferret Media/Shorts/Weekly/`, made with its first project. A folder you pick holds its sub-brands' and series' folders too, and **Use default** goes back. The location is this computer's own: Google Drive and your other computers never get it. Projects stay where they are when you change it, or move one to another brand.

**Train**, in the Training card at the top of a brand, sub-brand or series, opens a training thread. It runs on your own Claude, Codex or Antigravity, and it changes nothing in Resolve. Its first page writes the first message for you:

- **What to learn from**: tick **finished Resolve projects** in a list of Linker-Edit's projects and the projects in Resolve's library. Those in what you train are ticked already. Then a folder of **finished videos**, and if you have them the **raw footage** some were cut from and the brand's **assets**. Pick nothing, and the agent looks in Resolve itself and asks.
- **What to study**: cutting and pacing, structure, sound and music, titles and captions, color and framing. All are on; turn some off to train it again on just the rest. Cutting gets the most detail.
- **What it can't see**: anything else it should know, such as who watches.

Then it trains:

1. It works through what you picked in depth, cutting in the most detail.
2. It visits the projects one by one, read only, and looks at what a rendered video can't show: how the tracks are used, shot lengths, titles, where music starts and stops. They can be projects you've [added to Linker-Edit](#projects-and-threads) or any other in the library Resolve has open; it starts Resolve to list them when it isn't running. You're asked before Resolve leaves a project you're working in, and it goes back to that one afterwards.
3. It measures each video with the ffmpeg Linker-Edit comes with: length, aspect ratio, loudness and how much it swings, how quiet it gets, shot lengths and how the pace changes, hard cuts and jump cuts counted apart, how fast people talk and how long they pause, whether cuts fall between sentences or between words, and how the first 10 seconds go. It looks at two contact sheets, the whole video and its opening, and reads the transcript. A jump cut that leaves the picture nearly the same, such as a short pause cut from a still speaker, can go unseen here; the raw footage shows it. Measurements are kept in `~/LinkerEdit/cache/study` until a file changes.
4. With raw footage, it lines up what is said in the finished video with what is said in the raw files. That shows what the editor kept and cut, which take they used, whether they reordered, and how they tightened what they kept: pauses shortened, fillers trimmed, the footage sped up.
5. It tells you what it found, with the numbers, and asks only what it can't see: who watches, where the music comes from, where the examples disagree.
6. It proposes rules for what it trains and for each series. You see what changes and **Accept** or **Decline**. Nothing is saved without that.

While it works, the turn shows where it is: Projects, Videos, Raw footage, Notes, Rules. Once it has kept notes on an example, the Training card says what it learned from, and points at **Works on its own**. **Continue training** opens the thread again; **Train again** starts a new one, on newer videos or on one part.

`SKILL.md` is in the Agent Skills format, so you can use the same folder as a skill in Claude Code, Codex or Antigravity. A `RULES.md` from an earlier version becomes the `SKILL.md` the first time something in the brand, sub-brand or series is saved.

Its notes on each example are kept as files next to the rules, in `~/LinkerEdit/collections/<name>/examples`.

**It is laid out like code.** A project is a repository of one video, and it gets its rules from the folders of its brand, sub-brand and series:

```
~/LinkerEdit/collections/ferret-media/              the brand
  SKILL.md                                          what is always true for the brand
  examples/                                         the agent's notes on example videos
~/LinkerEdit/collections/reels/                     a series in it
  SKILL.md                                          how this kind of video is made
~/LinkerEdit/projects/Ferret Media/Reels/Reel 14/   a project in that series: a Git repository
  PROJECT.md                                        this video: brief, footage, decisions, feedback, status
  resolve/                                          its timelines as text, one save per turn
  AGENTS.md                                         written by Linker-Edit: everything above in one file, for the agent
```

The agent reads these files from the most general to the most specific, and the later one wins. It keeps `PROJECT.md` itself, so a new thread knows what the video is about, what is in the footage and what you already said. You can read and edit it under **Project file** in the right panel, next to Preview and History, and each change is saved in the project's edit history. Rules from a training use the same headings for every brand. **Must** holds what can be measured, such as length and aspect ratio, and the agent checks its cut against it before it shows you. When the agent makes or copies a timeline whose size or frame rate differs from the ones its Must lines give (such as `1080 × 1920`, `9:16` or `25 fps`), Resolve's tools tell it so, and how to make one that matches.

**New video**, in an empty thread of a project that has no `PROJECT.md` yet, takes a title, the footage folder and, if you have them, a concept and a script. A project without a brand can start this way too. Linker-Edit writes them to `PROJECT.md` and `SCRIPT.md` in the project's folder, which are in its edit history, and the agent starts. It never changes your script.

That project then **works on its own**, which is also a switch on a brand, a sub-brand, a series and in the project's settings. With it on, a new thread starts with New video, and the agent makes the whole first cut without asking questions: it imports and transcribes the footage, builds the cut the way the rules describe, checks its own work, renders it and measures the file against the rules' **Must** lines (length, aspect ratio, loudness, quiet stretches), and ends with a note of what it made, what it left out and what it decided for you. When it builds a new version of a timeline, you still make that version the main timeline yourself.

**It learns from your feedback, and you check what it learned.**

- When you give feedback, the agent first says what it understood, then fixes it.
- Feedback that will hold for the next video too becomes a **lesson**. The agent only proposes one after you've seen the fix, and shows it next to your own words. Decline it if that isn't what you meant.
- When you press **Use as main timeline**, the agent compares its first version with the one you approved, including what you changed in Resolve yourself, and proposes lessons from the difference.
- Lessons are listed under the rules on the Brands page, each with the words it came from, and you can remove any of them. It also shows how many rounds of feedback each approved edit took, so you can see whether the rules work.

What it can't do: it sees still frames, not motion, and it can't hear. It knows how loud a video is and where it's quiet, not whether a song fits. So formats driven by speech (talking head, interview, podcast, reels cut from longer talk) work best.

### Skills

A skill says how one kind of work is done, such as color grading. The agent sees a list of them and reads one when the work needs it, so they don't fill every chat. Linker-Edit brings six, for every project, with or without a brand:

- `video-editing`: from a brief or footage to a checked first cut. It has a file for a talking head, an interview, a scripted video and a short vertical one.
- `cutting-speech`: retakes, silences, filler words.
- `color-grading`: correct, match, then a look.
- `sound`: choosing music, levels, loudness.
- `titles-and-captions`: what to put on screen, and where.
- `fusion-animation`: any animation as a Fusion comp, with Fusion's tools and worked examples.

Bring your own skills by dropping them on the **Skills** card, or with **Import**: your own, for every project, in **Settings → Skills**; a brand's, sub-brand's or series' on the Brands page. Drop one `SKILL.md`, a skill's folder, a folder of many skills, or a `.zip` or `.skill` export, such as Claude's. Every `SKILL.md` makes its folder a skill, with its `references/`, `scripts/` and other text files; a loose `.md` file becomes a skill by itself. A skill of the same name is replaced whole. Hidden files, binaries and files over 256 KB are left out, and the app says which and why. One drop can be up to 8 MB.

**Import → From Git…** takes skills from a Git repo: paste a link to it, or to a folder or `SKILL.md` in it, such as `https://github.com/anthropics/skills`. Only folders with a `SKILL.md` come in; the repo's docs and code are left out without a word. A public GitHub repo downloads without Git. Any other host, or a private repo, needs Git installed on the computer Linker-Edit runs on, signed in to that host: Linker-Edit never asks for a password. Each skill keeps the link to where it came from and the commit, in its `SKILL.md` front matter under `metadata`, and shows the repo next to its name. **Update from Git** asks each repo once and replaces the skills whose files changed there; one that is gone from the repo stays until you remove it. Skills only update when you click it, so a skill never changes under you.

Each skill is a folder with a `SKILL.md` in the Agent Skills format, so you can also put one in place by hand:

```
~/LinkerEdit/skills/color-grading/SKILL.md                     for all your projects, with or without a brand
~/LinkerEdit/collections/ferret-media/skills/color-grading/    for a brand
~/LinkerEdit/collections/reels/skills/color-grading/           for a series
```

Skills of the same name add up. The agent reads all of them, and the most specific one wins where they disagree, so a series' skill only says what is different. The `description` in its front matter tells the agent what work it is for; an imported skill without one gets its first paragraph, and one that only adds to a skill of its name needs none.

Signed in with Linker, your own skills are on every computer you use, and a brand's are with everyone in its Linker org. Linker-Edit checks with Linker when it starts, when you sign in, right after an import or a removal, and every minute. A sub-brand's and a series' skills stay on the computer they're on, like the sub-brand or series itself. Each Skills card says where its list stands: **Synced with Linker**, **On this computer only**, or what's wrong.

- **Only admins and editors** of a brand's org can add or remove its skills; anyone in it gets them.
- **A skill Linker can't keep**, such as one over 64 files or 512 KB, or with a file name other than letters, digits, dots, dashes and underscores, stays on this computer, and the card says which and why.
- **Changed on two computers before they synced**, Linker's copy wins. The other is kept in `~/LinkerEdit/skills-bin/<date>/`.
- **Offline**, imports and removals happen on this computer, and Linker catches up when it's back.

## Library

**Library** at the bottom of the sidebar (or in Settings) opens the folders you reuse: music, sound effects, graphics, LUTs, footage, anything else. Linker-Edit only points at them. It never copies, moves or deletes a file in them.

- **Universal or this project.** Folders in the universal library are for every project, and are kept in `~/LinkerEdit/library.json`. A project's own folders come first for that project, and are kept in its `.linker-edit/local.json`, on this computer only.
- **Read once.** Adding a folder reads each file's length, channels and loudness (LUFS) with the ffmpeg Linker-Edit comes with. That's kept in `~/LinkerEdit/cache/library`, and **Rescan**, or starting the app, only reads files that are new or changed.
- **Notes for you and the agent.** A folder's note ("licensed for YouTube only") goes to the agent with every file from it. Star files, and give them tags and notes, to find them again.
- **The agent looks here first** for music, sound effects and graphics (`library_search`), and brings what it picks into a `Library/<Kind>` bin (`library_import`). A file already in the media pool is used again, not imported twice, and the library notes which project and timeline used it.
- **Plays in place.** The page plays files from the folder itself. Only files inside library folders are served, to this computer and your own devices over remote access.

## Transcripts

Ask for anything that depends on what's said, such as "transcribe the interview clips" or "cut the bits where I mention pricing". The agent transcribes the clips it needs with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`large-v3-turbo`) on this machine. Nothing is uploaded, and it costs nothing.

- **The speech engine installs itself** into `~/LinkerEdit/tools` when the app starts on a video editor: about 1.5 GB on Windows with an NVIDIA GPU, or 0.9 GB without one, where it runs on the CPU and is much slower. On a Mac it's about 0.9 GB and runs on the GPU through Metal on Apple silicon, or on the CPU on an Intel Mac. whisper.cpp has no Mac download of its own, so Linker-Edit builds one (`.github/workflows/whisper-macos.yml`). On Linux it downloads a CPU build. On Linux and macOS a `whisper-cli` already on your PATH comes first, such as a GPU build or Homebrew's. The sidebar shows the progress with **Cancel**, and offers **Set up** to try again if the download failed.
- **It's fast.** On an RTX 2060, a 3-minute clip takes about 9 seconds, model loading included.
- **Each transcript is kept** in `~/LinkerEdit/transcripts`, as text and as JSON with per-word times, until the clip's file changes. Asking again is instant.
- **Languages are detected per clip** by sampling it from start to end, so a clip that opens in English and goes on in Dutch is transcribed as Dutch, with the English parts kept in English. If you know the language, say so in your prompt.
- **Transcripts in Resolve itself:** ask for it, and the agent uses Resolve's own transcription instead. It stores the transcript on the clip, where you can edit by text. It never adds subtitles to a timeline unless you ask.

## Your computers

The sidebar lists the projects of all your computers, like T3 Code with several environments. A project lives on one computer: its threads run there, with that computer's Resolve, footage and agents, and two threads on two computers can work at the same time. With more than one computer, each thread shows the name of the computer it's on, and a computer icon next to each project in the folder button's menu says which one it's on (hover it for the name).

When a computer is offline, its threads stay in the sidebar, greyed and marked *offline*, as they were when it was last seen. You can't open or change them until it's back. The sidebar's foot shows Resolve and updates of the computer whose thread is open; Settings shows each computer's own.

Your other computers show up through Linker Connect or Tailscale, below.

## Linker Connect

Open your edit machine from your other computers, from anywhere, with your [Linker](https://linker.cool) account and nothing else to set up. It works like T3 Code's T3 Connect: Resolve, your footage and the agents stay on the edit machine, and your other computers show it live.

1. On the edit machine, sign in with Linker, then turn on **Linker Connect** in Settings → Remote access. It gets its own address, like `https://edit-0123456789abcdef.linker.cool`.
2. On the other computer, run Linker-Edit and sign in with the **same** Linker account. The edit machine's projects show up in its sidebar next to its own.

- **Up to 3 edit computers per Linker account.** The computers you only work from don't count. Unlink one in the same settings to make room.
- **Only your account gets in.** The edit machine asks Linker who a sign-in belongs to, and only lets in the account it was linked with. Each computer that opened it is listed under *Signed-in devices*, where you can sign it out at once; the iPad app, once it's out, shows there as a *Native app*. A sign-in lasts 30 days. Turning Linker Connect off, or signing out of Linker on the edit machine, signs every device out.
- **Linker makes the tunnel, not the traffic.** Linker only gives the edit machine a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/); chats, previews and media go through the tunnel straight to your edit machine. Linker-Edit runs `cloudflared` for it: one on PATH, or a pinned release it downloads once (20 to 55 MB) and checks by hash.
- **It stays on** across restarts, and is reachable while Linker-Edit runs on the edit machine.
- **Tailscale only, if you like.** Turn off **Use the tunnel** and the edit machine stays linked to your account without an address at Linker: your devices reach it over Tailscale (below), and it still counts toward the 3.

See [docs/sync-plan.md](docs/sync-plan.md) for how it's built.

## Remote access over Tailscale

Chat from another computer, such as a laptop on the couch or a PC at the office, while Resolve, your footage and the agents stay on your edit machine. It goes over your own [Tailscale](https://tailscale.com) network, so nothing is opened to the internet.

1. Install Tailscale on both computers and log in to the same account.
2. On the edit machine, open Settings → Remote access, then **Turn on** under Tailscale.
3. On the other computer, run Linker-Edit too. The edit machine's projects show up in its sidebar next to its own, and their threads run on the edit machine.

Only your own computers show up, and only once remote access is on and Linker-Edit is running on them. To update one, open its settings (choose it at the top of Settings) and use **About & updates**: it restarts Linker-Edit there into the new version. The address in the dialog, like `https://studio.tail1234.ts.net:8443`, also works in a browser on your devices, such as a tablet.

- **Only your devices get in.** Linker-Edit lets in devices logged in to the Tailscale account that owns the edit machine. Other people on a shared tailnet and tagged devices are turned away.
- **The first time, Tailscale may ask you to allow it.** If Tailscale Serve or HTTPS certificates are off for your tailnet, the dialog shows Tailscale's link to turn them on. Then click **Turn on** again.
- **It stays on** after Linker-Edit or the computer restarts, until you turn it off in the same dialog. While Linker-Edit isn't running, the address shows an error.
- **It uses port 8443**, so it doesn't take over an address you already serve on 443, such as T3 Code's. If 8443 is taken too, set `tailscalePort` in the config.

### Your own web address

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/FerretMedia/linker-edit/tree/main/apps/web)

Put Linker-Edit on your own free Cloudflare address and use your edit machines from any browser: sign in with Linker, allow the address once, and you're in the app with the projects of all your computers. It reaches each one over Tailscale when it can and through Linker Connect otherwise. **Sign out** is in Settings and at the bottom of the sidebar; see [apps/web](apps/web/README.md).

## Let other AIs drive Linker-Edit

Another AI on the same computer, such as T3 Code's agents, Claude Code or Codex, can use Linker-Edit the way you do: list your projects, start a thread with a prompt, send it more, read the chat and wait for the agent to finish. Linker-Edit is an MCP server for them at `http://127.0.0.1:4317/mcp` (another port if you set `port` in the config). Its tools:

- **list_projects**: your projects, which one is open in Resolve, and their newest threads, each *idle*, *working* or *waiting_for_user*.
- **start_thread**: a new thread with a prompt, in the project it names, else the one open in Resolve, else your only project.
- **send_message**: a message in a thread. While the agent works it steers the turn or waits in the queue, as your follow-up setting says.
- **read_thread**: the chat as text; a tool call shows only its name and how it went.
- **wait_for_thread**: waits up to 45 seconds for the agent to stop, then gives its state and last reply.

A message Linker-Edit refuses, for example while another thread works in Resolve, comes back to the AI as an error with the reason. Approvals and questions still wait for you in Linker-Edit. Only programs on this computer get in: never a web page, another device over Tailscale, or Linker Connect.

- **T3 Code:** add an MCP server named `linker-edit` with the URL `http://127.0.0.1:4317/mcp`.
- **Claude Code:** `claude mcp add --transport http linker-edit http://127.0.0.1:4317/mcp`
- **Codex:** `codex mcp add linker-edit --url http://127.0.0.1:4317/mcp`

**Without Linker-Edit**, Claude Code, Codex, T3 Code or another AI app can edit the project open in Resolve with the same Resolve tools through `resolve-mcp`, an MCP server of their own. It has no approvals or edit history: it backs the project up before its first change instead. [FerretMedia/resolve-mcp](https://github.com/FerretMedia/resolve-mcp) says how to install it.

## Sign in with Linker

Optional. Press **Sign in with Linker** at the bottom of the sidebar and sign in with your [Linker](https://linker.cool) account in your browser. The sidebar then shows who you are and your plan. Nothing else changes yet: this is the start of working on your Linker projects from Linker-Edit (see [docs/linker-plan.md](docs/linker-plan.md)).

- **Sign in on the edit machine itself.** Linker sends your browser back to Linker-Edit on `127.0.0.1`, so it works on the computer Linker-Edit runs on, on the default port 4317.
- **Linker-Edit asks for your name and email,** and to stay signed in. It keeps the sign-in in `~/LinkerEdit/linker-account.json`, readable only by you. **Sign out** in the account's menu removes it and tells Linker to forget it.

## Google Drive

Linker-Edit is getting a Google Drive sync of its own, so each of your computers keeps only the projects it works on (see [docs/brands-and-drive-plan.md](docs/brands-and-drive-plan.md)). Signing in comes first: **Settings > Accounts > Google Drive > Sign in**. A build without Linker-Edit's Google sign-in says it isn't set up yet.

- **Linker-Edit sees only its own files on your Drive:** the ones it makes and the ones you pick. That's the one permission it asks for; your name and email come from Drive.
- **Sign in on the edit machine itself.** Google sends your browser back to Linker-Edit on `127.0.0.1`.
- **It keeps the sign-in in `~/LinkerEdit/google-account.json`,** readable only by you. **Sign out** removes it and tells Google to forget it.
- **Your brands and projects sit in one folder on Drive:** `Linker-Edit/<brand>/<sub-brand>/<series>/<project>`, with the sub-brand and the series only when the project is in one. Each brand's, sub-brand's and series' folder holds its `collection.json` and `SKILL.md`, so its rules reach every computer. The iPad app reads the same folders.
- **Move to Drive** in a project's menu in the sidebar puts it there, in its brand's folder, and uploads it. Moving it to another brand, or renaming it, moves its folder on Drive too.
- **A project on Drive that isn't on this computer** shows greyed with a cloud at the end of the Projects menu. Click it, or open **Add project > Google Drive**, pick a folder for the copy and click **Mirror here**: it downloads into a folder of its own there, in the same brand, sub-brand and series, with their rules.
- **A project on Drive that this computer mirrors syncs both ways, every 30 seconds.** Its row in the sidebar and in the Projects menu shows a cloud: a tick when it's up to date, how far along it is while syncing, and an amber cloud when it can't sync. Hover the row to see why.
- **Brand rules change on any computer.** Linker-Edit looks at Drive every 5 minutes, and soon after you change a brand, sub-brand or series: the copy changed last wins. Deleting one here deletes its folder on Drive, unless a project on Drive is still in it. One deleted on another computer stays on this one, so a delete never takes your rules away.
- **Each computer keeps its own** edit history (`.git`), threads and `.linker-edit/local.json`. A file changed on two computers before they synced keeps both versions: the computer that syncs second renames its own to `<name> (from <computer>)`. A file you delete goes to Drive's bin and off your other computers; restore it in Drive to get it back.
- **One device edits a project's Resolve project at a time,** for a project in Resolve's local database. The first computer to open it in Resolve holds it, and `resolve/lock.json` on Drive says which device that is. On any other device, the chat says who's editing it and offers **Ask for it**. The device that holds it hands it over by itself, once Resolve is free: it exports the project to `resolve/<name>.drp`, waits until that and the rest of the project are on Drive, and passes the project on. Your iPad asks the same way. A device that hasn't been online for a day can be taken over with **Take over**: you get the version it last put on Drive.
- **Opening a project another device changed imports its newest `.drp`.** Resolve won't import over a project of the same name, so this computer's older copy is exported to `backups/` first, then replaced. When Resolve has several projects of that name and Linker-Edit doesn't know which is this one, it replaces none and asks you to rename the others. The media is found again in this computer's copy of the project's folder, so keep a project's media inside its folder; a clip whose file isn't there stays offline, and Linker-Edit says which.

## Testing

- `npm run check`: the lint (`npm run lint`, [oxlint](https://oxc.rs) with type information), unused files, exports and dependencies (`npm run knip`, [knip](https://knip.dev)), the typecheck and the unit tests, what CI runs on Linux. On Windows, CI runs only the unit tests. Run it before you push.
- `npm test`: unit tests. Free and offline. With Python installed, they also run every Resolve script (`packages/resolve-mcp/src/scripts`) against a stand-in Resolve, and the frame and silence tools against media made with ffmpeg.
- `npm run test:e2e`: drives the built app in a browser (`npx playwright install chromium` once). Claude is replaced by a recorded turn, so it costs nothing.
- `LINKER_EDIT_REPLAY=server/providers/fixtures/claude-turn.jsonl npm run dev`: the same replay, for UI work without spending tokens.
- `npm run record-fixture -- <claude|codex> <out.jsonl> "<prompt>"`: records a real turn on the cheapest models, for new provider tests.
- `npm run eval:review`: runs the review agents in `.claude/agents` on fixed changes (`apps/desktop/scripts/review-evals`), some with a problem planted, and checks each verdict. It costs a few cents of Claude; run it after changing an agent's prompt.
- `node apps/desktop/scripts/update-smoke.ts`, after `npm run build && node apps/desktop/scripts/build-desktop.ts --dir`: starts the unpacked desktop app against an update feed on your computer and checks that it downloads the update, stops its server and quits to install it, and says so when the install didn't take. On Linux, run it under `xvfb-run`. On macOS it installs a real update, so the app in `apps/desktop/release` is a version newer afterwards.
- `RECORD_IPAD_FIXTURES=1 npm test -- scripts/ipad-fixtures.test.ts`: records what the server sends over `/ws` into the test fixtures of the mobile apps' Kotlin core (`packages/mobile-core`). Run it after changing `shared/protocol.ts`; the mobile core's CI then checks the core still reads every message.
- `npm run test:figma`: writes the Figma plugin for its own port, waits until you run it in a scratch file in Figma desktop, then makes a thumbnail with a long title and a photo, renders and exports it, and checks the result.
- `npm run test:resolve`: checks Linker-Edit's Resolve tools in the real DaVinci Resolve Studio on your computer, with media it makes, and prints what each check measured. It starts Resolve if needed and works only in a project of its own, "Linker-Edit Resolve Test", in the local database: it saves the project you had open and opens it again at the end. It clears that project's timelines and bins at the start, and its own at the end when every check passed. It costs no tokens. Run it before releases and after Resolve updates.
- `npm run test:live -- --project "<scratch project>"`: runs real editing prompts against Resolve with approvals off, then checks that existing timelines and media are untouched. It then compacts the chat and continues it in a new session, as after a restart. It costs tokens; run it before releases and after Resolve updates. `--dry-run` only checks that it can see the project.

## Contributing

Linker-Edit is built in the open, and it's meant to stay small and obvious. The most useful contributions right now are:

- **Bug reports from real edits:** what you asked for, what the agent did, and what went wrong.
- **Workflow ideas:** editing tasks you'd hand to an assistant if you could.
- **Fixes**, especially to the Resolve integration and the guardrails.

For anything larger, please open an issue before writing the code, so we can agree on the approach.

## Credits

MIT licensed. Speech to text by [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) with OpenAI's Whisper model, and audio decoding by [FFmpeg](https://ffmpeg.org) through `ffmpeg-static` (GPL), both run as separate programs. Linker-Edit drives Resolve through the MCP server Blackmagic Design ships with DaVinci Resolve Studio; it starts your installed copy and doesn't distribute it. The edit history format follows [Vit](https://github.com/LucasHJin/vit). The interface is modelled on [T3 Code](https://github.com/pingdotgg/t3code); its theme tokens, color themes, provider icons and usage page are adapted from T3 Code, MIT licensed, Copyright (c) 2026 T3 Tools Inc. Built with SvelteKit. DaVinci Resolve is a trademark of Blackmagic Design; Linker-Edit is not affiliated with Blackmagic Design.
