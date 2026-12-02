import { describe, expect, it } from "vitest";
import { analyzeTimeline, type ReadClip, type TimelineRead } from "./timeline.ts";

const FPS = 25;
const FIRST = 90000;
const frames = (seconds: number) => Math.round(seconds * FPS);

/** A clip on the timeline from `at` for `seconds`, playing its media from `from` seconds at its own speed. */
function clip(id: string, at: number, seconds: number, more: Partial<ReadClip> & { from?: number } = {}): ReadClip {
  const { from = at, ...rest } = more;
  return {
    id,
    name: `${id}.mov`,
    start: FIRST + frames(at),
    end: FIRST + frames(at + seconds),
    source_start: frames(from),
    source_end: frames(from) + frames(at + seconds) - frames(at),
    media: "cam",
    ...rest,
  };
}

const title = (id: string, at: number, seconds: number): ReadClip => ({ ...clip(id, at, seconds), name: "Text+", media: null, source_start: null, source_end: null, fusion_comps: 1 });

function timeline(video: ReadClip[][], audio: ReadClip[][] = []): TimelineRead {
  const end = Math.max(FIRST, ...[...video, ...audio].flat().map((item) => item.end));
  const media = (name: string, seconds: number) => ({ name, path: `D:/${name}`, fps: FPS, frames: frames(seconds) });
  return {
    id: "t1",
    name: "Edit",
    frame_rate: "25",
    width: "1920",
    height: "1080",
    start_frame: FIRST,
    end_frame: end,
    video: video.map((items, i) => ({ track: i + 1, name: `Video ${i + 1}`, items })),
    audio: audio.map((items, i) => ({ track: i + 1, name: `Audio ${i + 1}`, items })),
    markers: [],
    media: { cam: media("cam.mov", 600), other: media("other.mov", 600), broll: media("broll.mov", 30), song: media("song.wav", 180), hit: media("hit.wav", 1) },
  };
}

describe("studying a timeline's cuts", () => {
  it("finds a jump cut and what it takes out, apart from a through edit", () => {
    // 4 s of talk, 2 s taken out, 4 s more, then a blade cut with nothing taken out.
    const study = analyzeTimeline(timeline([[clip("a", 0, 4), clip("b", 4, 4, { from: 6 }), clip("c", 8, 2, { from: 10 })]]));
    expect(study.cuts).toMatchObject({ main_track: "V1", clips: 3, cuts: 2 });
    expect(study.jump_cuts).toMatchObject({ count: 1, through_edits: 1, removed_total: 2, examples: [{ at: 4, removed: 2 }] });
    expect(study.microcuts.count).toBe(0);
  });

  it("counts microcuts that take pauses out, and how much faster the talk plays for it", () => {
    // Three clips of one take with 0.2 s and 0.4 s taken out: 10.6 s of it play in 10 s.
    const study = analyzeTimeline(timeline([[clip("a", 0, 4), clip("b", 4, 3, { from: 4.2 }), clip("c", 7, 3, { from: 7.6 })]]));
    expect(study.microcuts).toMatchObject({ count: 2, share_of_cuts: 1, examples: [{ at: 4, removed: 0.2 }, { at: 7, removed: 0.4 }] });
    expect(study.tightening).toMatchObject({ runs: 1, ratio: 1.06, examples: [{ from: 0, to: 10, clips: 3, ratio: 1.06 }] });
  });

  it("finds a cut back in the same file, and a return to a file earlier than where it was left", () => {
    const study = analyzeTimeline(
      timeline([[clip("a", 0, 4, { from: 10 }), clip("b", 4, 4, { from: 2 }), clip("c", 8, 2, { media: "other", from: 0 }), clip("d", 10, 2, { from: 1 }), clip("e", 12, 2, { media: "other", from: 30 })]]),
    );
    expect(study.reorders).toMatchObject({ back: 1, switches: 3, returns_earlier: 1, returns_later: 1 });
    expect(study.reorders.examples).toEqual([
      { at: 4, kind: "back", seconds: 12 },
      { at: 10, kind: "returns earlier", seconds: 5 },
      { at: 12, kind: "returns later", seconds: 28 },
    ]);
  });

  it("reads a retimed clip's speed from Resolve, and works it out from frames on a Resolve that doesn't say", () => {
    const native = analyzeTimeline(timeline([[clip("a", 0, 4), { ...clip("b", 4, 2, { from: 10 }), speed: 150 }]]));
    expect(native.speed).toMatchObject({ retimed: 1, share_of_time: 0.33, speeds: [{ value: 150, count: 1 }], examples: [{ at: 4, track: "V1", speed: 150 }] });
    // 4 s of the file in 2 s on the timeline.
    const derived = analyzeTimeline(timeline([[clip("a", 0, 4), { ...clip("b", 4, 2, { from: 10 }), source_end: frames(14) }]]));
    expect(derived.speed).toMatchObject({ retimed: 1, speeds: [{ value: 200, count: 1 }] });
    expect(derived.could_not_read.join(" ")).toMatch(/Clip speed/);
  });

  it("finds punch-ins where one take is zoomed in across a cut, and back out", () => {
    // In at a blade cut, out again at a jump cut.
    const study = analyzeTimeline(timeline([[clip("a", 0, 4), clip("b", 4, 4, { properties: { ZoomX: 1.2, ZoomY: 1.2 } }), clip("c", 8, 4, { from: 9 })]]));
    expect(study.punch_ins).toMatchObject({
      count: 2,
      in: 1,
      out: 1,
      with_time_removed: 1,
      steps: [
        { value: 1.2, count: 1 },
        { value: 0.83, count: 1 },
      ],
      examples: [
        { at: 4, zoom: [1, 1.2] },
        { at: 8, zoom: [1.2, 1] },
      ],
    });
    expect(study.framing.zoomed).toEqual({ clips: 1, on_main_track: 1 });
  });

  it("measures B-roll over the main track and the cuts it hides", () => {
    const study = analyzeTimeline(timeline([[clip("a", 0, 7), clip("b", 7, 13, { from: 7.5 })], [clip("x", 5, 5, { media: "broll", from: 0 })]]));
    expect(study.b_roll).toMatchObject({ overlays: 1, coverage: 0.25, first_at: 5, hides_cuts: 1, jump_cuts_hidden: 1 });
    expect(study.layers.tracks.map((track) => track.role)).toEqual(["main", "b-roll over main"]);
  });

  it("finds a J cut and an L cut, matching sound to picture by linked clips or else by file", () => {
    // Picture cuts at 4 s and 8 s. The second clip's sound starts 0.4 s early, and runs on 0.4 s past the next cut.
    const video = [clip("a", 0, 4, { linked: ["sa"] }), clip("b", 4, 4, { media: "other", from: 20, linked: ["sb"] }), clip("c", 8, 4, { from: 30, linked: ["sc"] })];
    const audio = [clip("sa", 0, 3.6, { linked: ["a"] }), clip("sb", 3.6, 4.8, { media: "other", from: 19.6, linked: ["b"] }), clip("sc", 8.4, 3.6, { from: 30.4, linked: ["c"] })];
    const expected = {
      j: 1,
      l: 1,
      share_of_cuts: 1,
      j_by: expect.objectContaining({ median: 0.4 }),
      examples: [
        { at: 4, kind: "J", by: 0.4 },
        { at: 8, kind: "L", by: 0.4 },
      ],
    };
    expect(analyzeTimeline(timeline([video], [audio])).audio.j_and_l_cuts).toMatchObject(expected);
    const unlinked = (items: ReadClip[]) => items.map(({ linked: _linked, ...item }) => item);
    expect(analyzeTimeline(timeline([unlinked(video)], [unlinked(audio)])).audio.j_and_l_cuts).toMatchObject(expected);
  });

  it("guesses what each audio track is for", () => {
    const study = analyzeTimeline(
      timeline(
        [[clip("a", 0, 30), clip("b", 30, 30, { from: 31 })]],
        [[clip("sa", 0, 30), clip("sb", 30, 30, { from: 31 })], [clip("m", 2, 50, { media: "song", from: 0 })], [0, 10, 20, 40].map((at) => clip(`h${at}`, at, 0.6, { media: "hit", from: 0 }))],
      ),
    );
    expect(study.audio.tracks.map((track) => track.role_guess)).toEqual(["dialogue", "music", "effects"]);
    expect(study.audio.music.plays).toEqual([{ track: "A2", from: 2, to: 52 }]);
    expect(study.audio.short_sounds).toMatchObject({ count: 4, per_minute: 4 });
  });

  it("studies an empty timeline without failing", () => {
    const study = analyzeTimeline(timeline([]));
    expect(study.timeline).toMatchObject({ seconds: 0, main_track: null, video_clips: 0 });
    expect(study.cuts).toMatchObject({ main_track: null, cuts: 0 });
    expect(study.jump_cuts.count).toBe(0);
  });

  it("studies a timeline with only titles: no main track, every title counted", () => {
    const study = analyzeTimeline(timeline([[title("t1", 0, 3), title("t2", 5, 3)]]));
    expect(study.cuts).toMatchObject({ main_track: null, cuts: 0 });
    expect(study.titles).toMatchObject({ count: 2, first_at: 0, with_fusion: 2, names: [{ value: "Text+", count: 2 }] });
    expect(study.layers.tracks[0]).toMatchObject({ role: "titles and generators", clips: 2 });
  });

  it("keeps a long talking-head edit's study short by cutting lists, never the numbers", () => {
    // 600 clips of one take, 0.3 s taken out at each cut: about 8 minutes.
    const clips = Array.from({ length: 600 }, (_, i) => clip(`c${i}`, i * 0.8, 0.8, { from: i * 1.1 }));
    const study = analyzeTimeline(timeline([clips], [clips.map((item) => ({ ...item, id: `s${item.id}` }))]));
    expect(study.jump_cuts.count).toBe(599);
    expect(study.jump_cuts.examples).toHaveLength(30);
    expect(study.jump_cuts.truncated).toEqual(["examples: the first 30 of 599"]);
    expect(JSON.stringify(study).length).toBeLessThan(30_000);
  });
});
