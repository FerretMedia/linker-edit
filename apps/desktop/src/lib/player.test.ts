import { describe, expect, it } from "vitest";
import type { PlayableClip, PlayableTimeline } from "#shared/protocol.ts";
import { clipsAhead, clipsAt, comparedMoment, formatTimecode, lookStyle, matchMoment, nearestCut } from "./player.ts";

const clip = (name: string, start: number, end: number, track = 1): PlayableClip => ({
  name,
  track,
  start,
  end,
  offset: 0,
  rate: 1,
  media: name,
  kind: "video",
  look: {},
});

// a [0–2) b [2–5) on V1, a gap until 6, c [6–8); a title on V2 over [1–3).
const video = [clip("a", 0, 2), clip("title", 1, 3, 2), clip("b", 2, 5), clip("c", 6, 8)];
const timeline: PlayableTimeline = { id: "t", name: "T", commit: null, fps: 24, width: 1920, height: 1080, duration: 10, video, audio: [], markers: [] };
const names = (clips: PlayableClip[]) => clips.map((c) => c.name);

describe("player", () => {
  it.each([
    [0, ["a"]],
    [1.5, ["a", "title"]],
    [2, ["b", "title"]],
    [5.5, []],
    [8, []],
  ])("shows the top of each track at %ss", (time, expected) => {
    expect(names(clipsAt(video, time))).toEqual(expected);
  });

  it("loads the clips starting in the next few seconds", () => {
    expect(names(clipsAhead(video, 1.5))).toEqual(["b"]);
    expect(names(clipsAhead(video, 4))).toEqual(["c"]);
  });

  it.each<[number, 1 | -1, number]>([
    [0, 1, 1],
    [1, 1, 2],
    [2.01, 1, 3],
    [5.5, 1, 6],
    [8, 1, 10],
    [10, 1, 10],
    [2, -1, 1],
    [2.01, -1, 1],
    [0.5, -1, 0],
  ])("from %ss, the cut in direction %i is at %ss", (time, direction, expected) => {
    expect(nearestCut(timeline, time, direction)).toBe(expected);
  });

  it.each([
    [0, "0:00:00"],
    [6.5, "0:06:12"],
    [61 + 23 / 24, "1:01:23"],
    [3600 * 2 + 5, "2:00:05:00"],
  ])("writes %ss as %s", (seconds, expected) => {
    expect(formatTimecode(seconds, 24)).toBe(expected);
  });

  it("turns Resolve's transform into CSS", () => {
    expect(lookStyle({ ZoomX: 1.3, ZoomY: 1.3, Pan: 192, Tilt: 108, RotationAngle: 90, Opacity: 50, FlipX: true }, 1920, 1080)).toBe(
      "transform: translate(10%, -10%) rotate(-90deg) scale(-1.3, 1.3); opacity: 0.5;",
    );
  });
});

describe("matchMoment", () => {
  const source = (media: string | null, start: number, end: number, offset: number, more: Partial<PlayableClip> = {}): PlayableClip => ({
    name: media ?? "Title",
    track: 1,
    start,
    end,
    offset,
    rate: 1,
    media,
    kind: media ? "video" : "missing",
    look: {},
    ...more,
  });
  const make = (video: PlayableClip[], audio: PlayableClip[] = []): PlayableTimeline => ({ ...timeline, duration: 20, video, audio });

  // Ten seconds of one camera take.
  const before = make([source("cam", 0, 10, 0)], [source("cam", 0, 10, 0)]);
  // The same take with the silences at 2–3 s and 6–7 s cut out, a title over the start, B-roll at 3–4 s and a new outro.
  const ai = make(
    [
      source("cam", 0, 2, 0),
      source("cam", 2, 5, 3),
      source("cam", 5, 8, 7),
      source("outro", 8, 9, 0),
      source(null, 0, 1, 0, { track: 3 }),
      source("broll", 3, 4, 1, { track: 2 }),
    ],
    [source("cam", 0, 2, 0), source("cam", 2, 5, 3), source("cam", 5, 8, 7)],
  );

  it.each([
    [1, 1],
    [2.5, 3.5],
    [3.5, 4.5],
    [6, 8],
  ])("finds %ss of the AI cut at %ss of the take, by source time", (time, expected) => {
    expect(matchMoment(ai, before, time)).toBeCloseTo(expected, 6);
  });

  it("has no matching frame for footage the other timeline doesn't have, or past the end", () => {
    expect(matchMoment(ai, before, 8.5)).toBeNull();
    expect(matchMoment(ai, before, 12)).toBeNull();
  });

  it("compares the last frame when playback stopped at the very end", () => {
    const cut = { ...make([source("cam", 0, 2, 0), source("cam", 2, 5, 3)]), duration: 5 };
    expect(comparedMoment(cut, 5)).toBeCloseTo(5 - 1 / 24, 6);
    expect(matchMoment(cut, before, comparedMoment(cut, 5))).toBeCloseTo(6 - 1 / 24, 6);
    expect(comparedMoment(cut, 2.5)).toBe(2.5);
  });

  it("follows the speed of the clip on both sides", () => {
    const fast = make([source("cam", 0, 5, 0, { rate: 2 })]);
    const slow = make([source("cam", 0, 20, 0, { rate: 0.5 })]);
    expect(matchMoment(fast, slow, 1.5)).toBeCloseTo(6, 6);
  });

  it("goes by the sound when the picture there is new", () => {
    const card = make([source("card", 0, 4, 0)], [source("cam", 0, 4, 2)]);
    expect(matchMoment(card, before, 1)).toBeCloseTo(3, 6);
  });

  it("picks the use of a repeated moment nearest the playhead", () => {
    const twice = make([source("cam", 0, 4, 0), source("cam", 10, 14, 0)]);
    expect(matchMoment(twice, twice, 1)).toBeCloseTo(1, 6);
    expect(matchMoment(twice, twice, 12.5)).toBeCloseTo(12.5, 6);
    expect(matchMoment(make([source("cam", 9, 13, 0)]), twice, 9.5)).toBeCloseTo(10.5, 6);
  });
});
