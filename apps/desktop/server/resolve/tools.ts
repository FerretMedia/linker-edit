// Linker-Edit's own Resolve tools, which agents get in the "linker" MCP server. Each runs a script from
// server/resolve/scripts through Resolve's own MCP server. Nothing here deletes media, bins or projects or
// opens another project.
import { DESIGN_SCHEMA, DESIGNS_FOLDER, MOTIONS, STOCK, STOCK_NAMES } from "./designs.ts";

const stock = (kind: "title" | "caption") => STOCK_NAMES.filter((name) => STOCK[name].kind === kind).join(", ");

/**
 * read: looks only. view: changes what Resolve shows, not the project, so it needs no OK and isn't an
 * edit. write: changes the project; waits for the user's OK in "ask" mode and is listed in the history.
 */
export type ResolveToolKind = "read" | "view" | "write";

export interface ResolveTool {
  name: string;
  kind: ResolveToolKind;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** Seconds the script may run, at most 60. */
  timeout?: number;
  /** Characters of result kept before Linker-Edit shortens it; MAX_TOOL_OUTPUT_CHARS when left out. */
  maxChars?: number;
}

/**
 * The tools Claude always has loaded. The rest wait behind its tool search until a task needs them, so
 * they cost no context in every chat.
 */
export const CORE_TOOLS = new Set([
  "start_resolve",
  "list_projects",
  "visit_project",
  "end_visit",
  "resolve_context",
  "list_timelines",
  "get_timeline",
  "list_media",
  "view_frames",
  "find_silences",
  "set_current_timeline",
  "create_timeline",
  "duplicate_timeline",
  "add_clips",
  "remove_clips",
  "set_clip_properties",
  "add_markers",
  "add_title",
  "render_timeline",
]);

const timelineRef = {
  type: "string",
  description: "The timeline's id or exact name. Leave out for the timeline open in Resolve.",
};
const itemIds = { type: "array", items: { type: "string" }, description: "Timeline item ids, as get_timeline lists them." };
const mediaIds = { type: "array", items: { type: "string" }, description: "Media pool item ids, as list_media or get_timeline list them." };

const tools: ResolveTool[] = [
  {
    name: "start_resolve",
    kind: "view",
    description:
      "Starts DaVinci Resolve when it isn't running, and opens this folder's project in it; in a setup thread it opens none, so list_projects can list Resolve's own projects. Use it when a tool says Resolve isn't running or sits at its Project Manager. Takes up to a few minutes. When the user may be working in another project, they are asked first.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    kind: "read",
    description:
      "The projects visit_project can open. First the user's projects in Linker-Edit that have a Resolve project: name, brand, sub-brand, series, and whether it's open in Resolve now. Then, under resolve, the other projects in the library Resolve has open, each with its Project Manager folder, at most 50. Blackmagic Cloud projects aren't listed: only the user opens those. When Resolve isn't running, it says so: start_resolve, then list again.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Lists only projects whose name contains this, ignoring case." } } },
  },
  {
    name: "visit_project",
    kind: "view",
    description:
      "Opens another project in Resolve to look at it, read only: one of the user's projects in Linker-Edit, or one in Resolve's library that list_projects lists. Until end_visit, the reading tools (list_timelines, get_timeline, study_timeline, list_media, get_clip_properties, get_transcription, view_frames, export_timeline) work on that project and every change is refused. The open project is saved first. Visit one after the other without going back in between.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "The project's name, as list_projects gives it." },
        folder: { type: "array", items: { type: "string" }, description: "A project in Resolve's library: its folder, as list_projects gives it. Needed when two there share a name." },
      },
      required: ["project"],
    },
  },
  {
    name: "end_visit",
    kind: "view",
    description: "Ends a visit and opens the project again that was open before it. A visit also ends by itself when your turn ends.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "resolve_context",
    kind: "read",
    description: "What Resolve has open: its version and page, the project, its database and the current timeline with its frame rate and size.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_timelines",
    kind: "read",
    description:
      'Every timeline in the open project: id, name, frame rate, size, first and last frame, track counts, and which one is current.',
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_timeline",
    kind: "read",
    description:
      'A timeline\'s clips per track, its subtitles and its markers. Each clip has id, name, start and end (timeline frames, end exclusive), source_start and source_end (frames in its media) and media (a media pool id; "media" at the top maps ids to name, file path and fps). Each subtitle has id, start, end and text. Marker frames count from the timeline\'s first frame. Narrow long timelines with track_type, track and a frame range.',
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        track_type: { type: "string", enum: ["video", "audio", "subtitle"], description: "Only video, audio or subtitle tracks." },
        track: { type: "integer", description: "Only this track number, starting at 1." },
        from_frame: { type: "integer", description: "Only clips that end at or after this timeline frame." },
        to_frame: { type: "integer", description: "Only clips that start at or before this timeline frame." },
        properties: {
          type: "boolean",
          description:
            "Also return every clip's properties (transform, crop, opacity…), type, speed, linked clips, clip color, Fusion comps and effects, each track's on or off and channels, and each media's type and length in frames. Long.",
        },
      },
    },
  },
  {
    name: "study_timeline",
    kind: "read",
    description:
      "Studies how a timeline is cut, to learn an editor's style: pace (cuts per minute and clip lengths, and how they change from the opening to the close), jump cuts and microcuts that take pauses out (how much each removes, and how much faster the talk plays than it was shot), punch-ins, reordering, speed changes, zoom, position and crop, B-roll and titles over the main track, each audio track's role and its J and L cuts, how much of each file is used, gaps, disabled clips, markers, transitions and effects. Every finding comes with its first cases, at seconds from the timeline's start. Long: one call per timeline.",
    inputSchema: { type: "object", properties: { timeline: timelineRef } },
    maxChars: 40_000,
  },
  {
    name: "list_media",
    kind: "read",
    description:
      'The media pool: every bin\'s path ("Master/Interviews") and the clips with id, name, bin, type, file path, fps, frames, duration, resolution, start timecode and audio channels.',
    inputSchema: {
      type: "object",
      properties: {
        bin: { type: "string", description: 'Only this bin and the bins inside it, by path ("Master/Interviews") or name.' },
        search: { type: "string", description: "Only clips whose name or file path contains this, ignoring case." },
        limit: { type: "integer", description: "At most this many clips. Defaults to 200." },
      },
    },
  },
  {
    name: "get_clip_properties",
    kind: "read",
    description: "Media pool clips' properties as Resolve names them (\"FPS\", \"File Path\", \"Duration\", \"Video Codec\", \"Comments\"…).",
    inputSchema: {
      type: "object",
      properties: { media_ids: mediaIds, properties: { type: "array", items: { type: "string" }, description: "Only these properties." } },
      required: ["media_ids"],
    },
  },
  {
    name: "get_transcription",
    kind: "read",
    description:
      "The transcript Resolve keeps on a media pool clip (made by transcribe_in_resolve or in Resolve), with timecodes. Says so while Resolve is still transcribing.",
    inputSchema: {
      type: "object",
      properties: { media_id: { type: "string" }, words: { type: "boolean", description: "Also return each word's timecodes. Long." } },
      required: ["media_id"],
    },
  },
  {
    name: "set_current_timeline",
    kind: "view",
    description: "Opens a timeline in Resolve, so the user sees it. Changes nothing in it.",
    inputSchema: { type: "object", properties: { timeline: timelineRef }, required: ["timeline"] },
  },
  {
    name: "create_timeline",
    kind: "write",
    description:
      'Makes a new, empty timeline with that name (a number is added when the name is taken) and opens it. Leave out the size and frame rate to use the project\'s.',
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        width: { type: "integer" },
        height: { type: "integer" },
        frame_rate: {
          type: "number",
          description: "Frames per second, like 25, 29.97 or 59.94. The result has the rate Resolve set; refused_settings lists what it wouldn't take.",
        },
        start_timecode: { type: "string", description: 'Like "01:00:00:00".' },
        replaces: {
          type: "string",
          description:
            "When this is a new version of an existing timeline (like a tightened cut of it): that timeline's id or exact name. Once the user is happy with the new one, they can make it the main timeline.",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "duplicate_timeline",
    kind: "write",
    description:
      'Copies a timeline to a new one and opens the copy. Every clip on the copy has a new id: read them with get_timeline before changing clips. Once the user is happy with the copy, they can make it the main timeline.',
    inputSchema: {
      type: "object",
      properties: { timeline: timelineRef, name: { type: "string", description: 'Defaults to "<timeline> copy".' } },
    },
  },
  {
    name: "reframe",
    kind: "write",
    description:
      'Makes a vertical (1080 × 1920) or square (1080 × 1080) version of a timeline in one call: a copy named "<timeline> vertical" (or "square") at that size, opened, with every video clip zoomed to fill the frame and moved to its subject. Resolve\'s Smart Reframe follows the subject through each clip; a clip in clips is moved so the point you give is in the middle, as far as its picture reaches. Returns each clip\'s zoom and position, and its middle frame as an image to check. On a timeline already that size nothing is copied: only the clips in clips are moved again, or every clip without clips. Titles and generators stay as they are.',
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        shape: { type: "string", enum: ["vertical", "square"], description: 'Defaults to "vertical".' },
        name: { type: "string", description: 'For the copy. Defaults to "<timeline> <shape>".' },
        clips: {
          type: "array",
          description: "Clips to place by hand, by their id on timeline: where the subject is in the clip's own picture.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              x: { type: "number", minimum: 0, maximum: 1, description: "From the picture's left edge, 0 to 1: 0.5 is the middle." },
              y: { type: "number", minimum: 0, maximum: 1, description: "From its top edge, 0 to 1. Defaults to 0.5." },
            },
            required: ["id", "x"],
          },
        },
        smart_reframe: { type: "boolean", description: "Defaults to true. Off, clips not in clips stay centred." },
      },
    },
  },
  {
    name: "add_clips",
    kind: "write",
    description:
      'Puts media pool clips on a timeline and opens it. Each clip takes the fields get_timeline returns, so a saved timeline\'s rows from the edit history (cuts.json, audio.json) can be passed back as they are. Without start a clip goes after the last one; clips with a source range and no start go back to back, each placed from the exact time before it so a run of pieces stays in time. A subtitle file (an .srt from import_media) goes on a subtitle track, its first subtitle at start and the rest after it as the file times them; the result lists each subtitle. one_channel lists the clips whose sound is on one channel only, as a mic plugged into one side records it.',
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        clips: {
          type: "array",
          items: {
            type: "object",
            properties: {
              media: { type: "string", description: "Media pool item id." },
              source_start: { type: "number", description: "First frame of the media to use. Without start, pass it unrounded (seconds × fps)." },
              source_end: { type: "number", description: "End frame in the media, as get_timeline reports it. A still image is source_end - source_start frames long." },
              start: { type: "number", description: "Timeline frame to place it at, counted as in get_timeline. A timeline begins at its start_frame, which is hardly ever 0." },
              track: { type: "integer", description: "Track number, starting at 1. Missing tracks are added." },
              type: { type: "string", enum: ["video", "audio", "both", "subtitle"], description: 'Which part of the clip. Defaults to "subtitle" for a subtitle file and "both" for the rest.' },
            },
            required: ["media"],
          },
        },
      },
      required: ["clips"],
    },
    timeout: 60,
  },
  {
    name: "remove_clips",
    kind: "write",
    description: "Takes clips and subtitles off a timeline and opens it. Their media stays in the media pool.",
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        item_ids: itemIds,
        ripple: { type: "boolean", description: "Close the gaps they leave." },
      },
      required: ["item_ids"],
    },
  },
  {
    name: "set_clip_properties",
    kind: "write",
    description:
      'Sets clip properties on a timeline\'s clips and opens it, by Resolve\'s names: Pan, Tilt, ZoomX, ZoomY, Opacity, RotationAngle, CropLeft/Right/Top/Bottom, FlipX, FlipY, CompositeMode, AudioVolume (dB), AudioPan and more (get_scripting_docs section "Looking up Timeline item properties"). Pan and Tilt move clips in timeline pixels, except Tilt on a timeline whose shape isn\'t the project\'s: there one unit moves tilt_pixels_per_unit pixels, so divide the pixels you want by it. enabled turns clips on or off. speed changes how fast clips play and returns their new start and end.',
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        item_ids: itemIds,
        properties: { type: "object", description: 'Like {"ZoomX": 1.2, "ZoomY": 1.2}.' },
        fade_in: { type: "integer", minimum: 0, description: "Frames to fade in over: sound on an audio clip, from black on a video clip. 0 takes it away." },
        fade_out: { type: "integer", minimum: 0, description: "Frames to fade out over." },
        enabled: { type: "boolean" },
        speed: {
          type: "number",
          exclusiveMinimum: 0,
          description:
            "Percent: 200 plays twice as fast, 50 at half speed. A faster clip is trimmed to play the same part of its media and leaves a gap after it; a slower one keeps its length and plays less, unless ripple.",
        },
        ripple: { type: "boolean", description: "With speed: the clip takes the length the new speed gives it, and the clips after it on its track move to close the gap or make room." },
        audio_channel: {
          type: "integer",
          minimum: 1,
          description: "Audio clips: plays this channel of the clip's file on both sides, for a mic recorded on one channel (add_clips' one_channel says which).",
        },
      },
      required: ["item_ids"],
    },
  },
  {
    name: "add_markers",
    kind: "write",
    description: "Adds markers to a timeline. Frames count from the timeline's first frame, as get_timeline reports markers.",
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        markers: {
          type: "array",
          items: {
            type: "object",
            properties: {
              frame: { type: "integer" },
              color: { type: "string", description: 'Resolve\'s marker colors: "Blue", "Cyan", "Green", "Yellow", "Red", "Pink", "Purple", "Fuchsia", "Rose", "Lavender", "Sky", "Mint", "Lemon", "Sand", "Cocoa", "Cream". Defaults to Blue.' },
              name: { type: "string" },
              note: { type: "string" },
              duration: { type: "integer", description: "In frames. Defaults to 1." },
            },
            required: ["frame"],
          },
        },
      },
      required: ["markers"],
    },
  },
  {
    name: "restore_timeline",
    kind: "write",
    description:
      'Rebuilds a timeline exactly as it was in a save of the edit history, as a new "<name> (restored <commit>)" timeline: its size, frame rate and start timecode, every clip on its track, clip properties, disabled clips and markers. Nothing that exists changes. When the saved timeline still exists, the restored one can replace it once the user approves. Titles, generators, color grades and effects aren\'t in the history; the result lists what was left out. Use this to undo or go back to a saved version.',
    inputSchema: {
      type: "object",
      properties: {
        commit: { type: "string", description: "The save's commit hash, from git log -- resolve or the user." },
        timeline: { type: "string", description: "The timeline's id or exact name in that save." },
      },
      required: ["commit", "timeline"],
    },
  },
  {
    name: "import_media",
    kind: "write",
    description: 'Imports files on this computer into a media pool bin, made when missing ("AI imports" by default). Returns the new clips\' ids.',
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, description: "Absolute file paths." },
        bin: { type: "string", description: 'Bin path under the media pool\'s root, like "AI imports/Music".' },
      },
      required: ["paths"],
    },
    timeout: 60,
  },
  {
    name: "transcribe_in_resolve",
    kind: "write",
    description:
      "Starts Resolve's own transcription of media pool clips. Resolve stores the transcript on each clip, where the user sees it and can edit by text. Only when the user asks for transcripts in Resolve; the linker transcribe tool is faster for reading what is said.",
    inputSchema: {
      type: "object",
      properties: { media_ids: mediaIds, speakers: { type: "boolean", description: "Detect speakers too." } },
      required: ["media_ids"],
    },
  },
  {
    name: "view_frames",
    kind: "read",
    description:
      "Shows you frames as images, to see what footage looks like or to check your edit. Either timeline frames (Resolve renders the exact picture, with color and effects, then puts the playhead back), or moments of a media file in seconds. At most 12 frames per call.",
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        frames: { type: "array", items: { type: "integer" }, description: "Timeline frames, like get_timeline's start." },
        file: { type: "string", description: "Instead of a timeline: an absolute media file path (list_media's file_path)." },
        seconds: { type: "array", items: { type: "number" }, description: "With file: moments in seconds from the file's start." },
      },
    },
    timeout: 60,
  },
  {
    name: "find_silences",
    kind: "read",
    description:
      'Finds the silent stretches in media files on this computer, from their audio, to cut silences and pauses. Returns per file its duration and the silent ranges in seconds from the file\'s start (source frame = seconds × the clip\'s fps), plus the "speech" ranges between them. Fast: no transcription.',
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" }, description: "Absolute file paths (list_media's file_path)." },
        min_silence: { type: "number", description: "Shortest pause to report, in seconds. Defaults to 0.5." },
        threshold_db: { type: "number", description: "Quieter than this counts as silence, in dB. Defaults to -35; use -45 for quiet rooms, -25 for noisy ones." },
        padding: { type: "number", description: "Seconds of each silence kept next to speech, so cuts don't clip words. Defaults to 0.1." },
        speech_band: {
          type: "boolean",
          description:
            "Listens only to a voice's frequencies, about 300 to 3400 Hz, so bass from music or a PA, rumble and wind don't count as sound. For loud places such as festivals and events, when it finds no silences otherwise; still none, with threshold_db -30 too. Noise in the voice's own range, such as a talking crowd, still counts.",
        },
      },
      required: ["files"],
    },
  },
  {
    name: "export_timeline",
    kind: "read",
    description:
      'Writes a timeline to an interchange file in the project\'s working folder (exports/): OTIO, EDL, FCPXML, FCP 7 XML, AAF, CSV or DRT. Changes nothing in Resolve. An OTIO you edit can come back as a new timeline with import_timeline.',
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        format: { type: "string", enum: ["otio", "edl", "fcpxml", "fcp7xml", "aaf", "csv", "drt"], description: 'Defaults to "otio".' },
        name: { type: "string", description: "File name without extension. Defaults to the timeline's name." },
      },
    },
  },
  {
    name: "import_timeline",
    kind: "write",
    description:
      'Makes a new timeline from an OTIO, EDL, FCPXML, FCP 7 XML or AAF file, linked to clips already in the media pool, and opens it. Useful for edits easier to write as a file than clip by clip.',
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The file: absolute, or relative to the working folder." },
        name: { type: "string" },
        import_media: { type: "boolean", description: "Also import the media files it names into the media pool. Off by default." },
      },
      required: ["path", "name"],
    },
    timeout: 60,
  },
  {
    name: "add_title",
    kind: "write",
    description:
      'Adds a Fusion title (Text+ by default) with your text to a timeline from a frame for a length, with no animation. It goes on the top video track named "Titles", or a new top track when that one is locked or taken then; no other clip moves. For an animated lower third or title card, use add_animated_title.',
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        text: { type: "string" },
        frame: { type: "integer", description: "Timeline frame to start at. Defaults to the playhead." },
        duration: { type: "integer", minimum: 1, description: "In frames. Defaults to Resolve's standard 5 seconds." },
        title: { type: "string", description: 'Another Fusion title by its name in Resolve\'s Effects library. Defaults to "Text+".' },
        size: { type: "number", description: "Text+ size, 0 to 0.5; Resolve's default is 0.08." },
        font: { type: "string" },
      },
      required: ["text"],
    },
  },
  {
    name: "add_animated_title",
    kind: "write",
    description: `Adds an animated lower third (a name, and a role under it) or title card (up to about six words) to a timeline, from any frame for any length, in a design: a stock one (${stock("title")}) or one saved with save_design. It is a Fusion title the user can change on Resolve's Fusion page: its text, font, size, colors and keyframes. It goes on the top video track named "Titles", or a new top track when that one is locked or taken then, and keeps to the part of the frame a phone's buttons don't cover. lower_third: left, low in the frame, a yellow bar beside it. title: big capitals in the middle. Both slide in: each part rises into place from behind its own edge and drops away at the end. The way out stays at the end when the title is trimmed. The result gives frames to check with view_frames.`,
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        text: { type: "string", description: "The name on a lower third, or the title's words." },
        subtitle: { type: "string", description: "The smaller line under it: a lower third's role, or a line under a title." },
        design: { type: "string", description: 'A stock design or a saved one, by name. Defaults to "lower_third".' },
        frame: { type: "integer", description: "The timeline frame it starts at." },
        duration: {
          type: "integer",
          description: "In frames, the way in and out included. Defaults to enough to read it twice: about 2 seconds plus a third of a second per word, plus the animations.",
        },
        position: { type: "number", description: "Where it sits for this title only, in the part of the frame safe for text: 0 its top, 1 its bottom. Defaults to the design's." },
      },
      required: ["text", "frame"],
    },
  },
  {
    name: "add_fusion",
    kind: "write",
    description: `Adds any Fusion animation to a timeline as a Fusion comp the user can open and change on the Fusion page, never as rendered video: shapes, backgrounds, particles, text animated per character, logo reveals, glitches, or an effect on a clip such as a zoom, a shake or a mask reveal. Read the fusion-animation skill first: it has the graph format, Fusion's tool and input ids, keyframes and expressions, and worked graphs. The graph names its tools by Fusion's RegID with their inputs; one tool is its output, and controls name inputs for values (and the Inspector of a saved design). Pass a graph, or the name of a graph design saved with save_design, with values for its controls. On a clip, the graph goes into the clip's own Fusion comp and reads its picture as MediaIn1, replacing the clip's earlier add_fusion effect; anywhere else, it goes on a new Fusion clip from a frame for a length, on a top video track named "Graphics" by default. Keyframes count from the clip's first frame, 0. The result says which tools Fusion didn't make and which inputs it doesn't have: fix those, then look at the frames it names with view_frames.`,
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        graph: {
          type: "object",
          description: 'The animation: {"tools": {name: {"type": RegID, "inputs": {id: value}}}, "output": a tool\'s name, "controls": [{"tool", "input", "name"}]}. The fusion-animation skill has the format.',
          properties: {
            tools: { type: "object", additionalProperties: { type: "object", properties: { type: { type: "string" }, inputs: { type: "object" } }, required: ["type"] } },
            output: { type: "string" },
            controls: {
              type: "array",
              items: { type: "object" },
              description: 'Inputs that values set by name, in the Inspector of a saved design: {"tool", "input": an input id or a list of them for a row, "name"}.',
            },
            ease: { type: "string" },
          },
          required: ["tools", "output"],
        },
        design: { type: "string", description: "A graph design saved with save_design, by name, in place of graph." },
        values: { type: "object", description: "Values for the graph's controls by name, for this placement only: a number, text, a point [x, y], or a list for a control that sets several inputs." },
        target: {
          type: "object",
          description: 'Where it goes: {"clip": a video clip\'s id from get_timeline} for an effect on that clip, or {"frame": the timeline frame it starts at, "duration": frames, "track": a video track\'s name, "Graphics" by default}.',
          properties: { clip: { type: "string" }, frame: { type: "integer" }, duration: { type: "integer" }, track: { type: "string" } },
        },
      },
      required: ["target"],
    },
    timeout: 60,
  },
  {
    name: "save_design",
    kind: "view",
    description: `Saves a design of your own for add_animated_title (a title design), add_captions (a caption design) or add_fusion (a graph design: pass its graph, as add_fusion takes one, and nothing else), or changes one you saved: its look and how it comes in and goes out. It starts from based_on, which also sets its kind, or from the saved design of that name, or from lower_third, and every field you pass changes it. Motions: ${Object.keys(MOTIONS).join(", ")}, or effects of your own that Fusion animates natively, together: fade, slide (from a direction, by a distance or from behind its own edge), scale (from a size), and for titles write_on (letter by letter), each part taking seconds or frames of the timeline at a pace (easing), and for titles stagger seconds apart. A caption design also sets the words and lines on screen at once, the color of the word being said, and whether words appear as they are said. It is kept on this computer for every project, and Resolve lists it in its Effects library under "${DESIGNS_FOLDER}" after its next restart. The result is the whole design. Nothing is added to a timeline.`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Its name, up to 60 characters: the user sees it in Resolve's Effects library. Not a stock design's." },
        based_on: { type: "string", description: `A stock design or a saved one to start from. Titles: ${stock("title")}. Captions: ${stock("caption")}.` },
        graph: { type: "object", description: "A graph design's whole graph, as add_fusion takes it. Its controls become the design's values." },
        ...DESIGN_SCHEMA,
      },
      required: ["name"],
    },
  },
  {
    name: "add_captions",
    kind: "write",
    description: `Adds captions to a timeline. First as Resolve's own subtitles, which Resolve Studio makes from the timeline's audio onto a subtitle track where the user can edit the text; subtitles already on the timeline are kept as they are, edits included. With no design that is all, and tell_user in the result says what to tell the user. With a design, it also transcribes the speech on an audio track (cached), times the subtitles' words by it, and adds each caption as a Fusion title in that design on a top video track named "Captions": the word being said in the design's highlight color, words appearing as they are said if the design says so. The subtitle track is then turned off so they don't show twice. Captions keep to the part of the frame a phone's buttons don't cover and never run across a cut. Stock designs: ${stock("caption")}; or one saved with save_design. Only when the user or the rules ask for captions. The result lists each caption at its timeline frames, and the ids of the caption clips.`,
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        design: { type: "string", description: "A caption design, stock or saved, by name. Leave out for Resolve's own subtitles only." },
        track: { type: "integer", description: "The audio track with the speech, for timing captions in a design. Defaults to 1." },
        language: { type: "string", description: 'Spoken language as a Whisper code such as "en" or "nl", for the subtitles and the transcript. Leave out to detect it.' },
        corrections: {
          type: "object",
          additionalProperties: { type: "string" },
          description: 'Words heard wrong, as heard → as written, one word each: {"farret": "Ferret"}. Names and numbers first. They are fixed on the subtitle track too.',
        },
        from_frame: { type: "integer", description: "Only captions from this timeline frame on. Resolve subtitles the whole timeline." },
        to_frame: { type: "integer", description: "Only captions up to this timeline frame." },
      },
    },
  },
  {
    name: "set_tracks",
    kind: "write",
    description: "Names, turns on or off, and locks a timeline's tracks, and opens it. Tracks that don't exist yet are added.",
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        tracks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["video", "audio", "subtitle"] },
              index: { type: "integer", description: "From 1." },
              name: { type: "string" },
              enabled: { type: "boolean" },
              locked: { type: "boolean" },
            },
            required: ["type", "index"],
          },
        },
      },
      required: ["tracks"],
    },
  },
  {
    name: "remove_markers",
    kind: "write",
    description: 'Removes markers from a timeline, by frame or by color ("All" for every one).',
    inputSchema: {
      type: "object",
      properties: { timeline: timelineRef, frames: { type: "array", items: { type: "integer" } }, color: { type: "string" } },
    },
  },
  {
    name: "set_color",
    kind: "write",
    description:
      "Grades a timeline's clips: a LUT or a CDL on a node of each, or copy_from another clip's grade onto them (to match shots).",
    inputSchema: {
      type: "object",
      properties: {
        timeline: timelineRef,
        item_ids: itemIds,
        lut: { type: "string", description: "LUT file: absolute, or relative to Resolve's LUT folder (Resolve's list_luts shows them)." },
        cdl: {
          type: "object",
          description: "Each of slope, offset and power is one number or [r, g, b].",
          properties: { slope: {}, offset: {}, power: {}, saturation: { type: "number" } },
        },
        node: { type: "integer", description: "Node number for lut and cdl. Defaults to 1." },
        copy_from: { type: "string", description: "Timeline item id whose grade to copy." },
      },
      required: ["item_ids"],
    },
  },
  {
    name: "organize_media",
    kind: "write",
    description:
      'Organizes media pool clips without deleting anything: moves them into a bin (made when missing), sets their clip color, adds a flag, and writes metadata such as "Comments", "Keywords", "Description", "Scene", "Shot" or "Take". Good for marking selects.',
    inputSchema: {
      type: "object",
      properties: {
        media_ids: mediaIds,
        bin: { type: "string", description: 'Bin path, like "Selects/Interviews".' },
        clip_color: { type: "string", description: '"Orange", "Apricot", "Yellow", "Lime", "Olive", "Green", "Teal", "Navy", "Blue", "Purple", "Violet", "Pink", "Tan", "Beige", "Brown", "Chocolate".' },
        flag: { type: "string", description: 'Flag color, like "Green" or "Red".' },
        metadata: { type: "object", description: 'Like {"Comments": "Best take", "Keywords": "interview, outdoor"}.' },
      },
      required: ["media_ids"],
    },
  },
  {
    name: "detect_scene_cuts",
    kind: "write",
    description: "Has Resolve cut a timeline's clips where the scene changes, to split long recordings into shots. Waits until Resolve is done.",
    inputSchema: { type: "object", properties: { timeline: timelineRef } },
  },
  {
    name: "render_options",
    kind: "read",
    description: "What render_timeline can use: Resolve's render presets, file formats, and the codecs of one format.",
    inputSchema: { type: "object", properties: { format: { type: "string", description: 'Format to list codecs for, like "mp4" or "mov".' } } },
  },
  {
    name: "render_timeline",
    kind: "write",
    description:
      "Renders a timeline to a file, by default an H.264 MP4 at the timeline's size in the working folder's renders/ folder, and waits until it's done. Puts Resolve's timeline, page and render settings back after. Use a preset, or format, codec and size, and optionally a frame range. Pass loudness to deliver at a loudness target, which Resolve itself can't: the brand's, or -14 LUFS and -1 dBTP for YouTube and streaming.",
    inputSchema: {
      type: "object",
      properties: {
        timeline: { type: "string", description: "The timeline's id or exact name. Leave out for the one open in Resolve." },
        preset: { type: "string", description: "One of Resolve's render presets (render_options)." },
        format: { type: "string", description: 'Like "mp4" or "mov".' },
        codec: { type: "string", description: 'Like "H264", "H265" or "ProRes422HQ" (render_options).' },
        width: { type: "integer" },
        height: { type: "integer" },
        from_frame: { type: "integer", description: "First timeline frame to render." },
        to_frame: { type: "integer", description: "Last timeline frame to render." },
        audio_only: { type: "boolean" },
        name: { type: "string", description: "File name without extension. Defaults to the timeline's name." },
        dir: { type: "string", description: "Absolute output folder. Defaults to renders/ in the working folder." },
        loudness: {
          type: "object",
          description:
            'After rendering, ffmpeg measures the sound and brings it to this target: one gain change when that keeps true peaks under true_peak, otherwise loudnorm\'s limiter and compression ("dynamic"). The picture is copied untouched; the sound is encoded again. Returns the loudness before and after.',
          properties: {
            lufs: { type: "number", description: "Integrated loudness, like -14." },
            true_peak: { type: "number", description: "Highest true peak in dBTP. Defaults to -1." },
          },
          required: ["lufs"],
        },
      },
    },
  },
];

export const RESOLVE_TOOLS: readonly ResolveTool[] = tools;

/** The app's own: they work with which project Resolve has open, which no script may change. */
export const APP_TOOLS = new Set(["start_resolve", "list_projects", "visit_project", "end_visit"]);

/** What shows or changes something in a visited project; visits only read. */
export const refusedInVisit = (tool: ResolveTool) => tool.kind === "write" || tool.name === "set_current_timeline";

export function findResolveTool(name: string): ResolveTool | undefined {
  return tools.find((tool) => tool.name === name);
}
