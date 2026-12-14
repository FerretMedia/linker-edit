// The stills of a project's main timeline, with the real script against the stand-in Resolve.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { FAKE_RESOLVE_MODULE, hasPython, pythonConnection } from "@linker-edit/resolve-mcp/testing.ts";
import { mainTimelineStills } from "./stills.ts";
import { recordOrigin } from "./versions.ts";

const STATE = {
  project: {
    name: "Doc",
    id: "doc-id",
    current: "Edit",
    timelines: [
      { id: "t1", name: "Edit", video: [[{ id: "i1", start: 90000, end: 90050, media: "m1" }]], audio: [] },
      { id: "t2", name: "AI - Cut", video: [[{ id: "i2", start: 90000, end: 90025, media: "m1" }, { id: "i3", start: 90025, end: 90050, media: "m1" }]], audio: [[]] },
    ],
  },
  media: { name: "Master", clips: [{ id: "m1", name: "m1.mov", path: "D:/m1.mov" }], folders: [] },
};

function setup(state: object = STATE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-stills-"));
  const stateFile = path.join(dir, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const connection = pythonConnection(FAKE_RESOLVE_MODULE, { FAKE_RESOLVE: stateFile });
  const project = path.join(dir, "project");
  fs.mkdirSync(project);
  const calls = () =>
    fs.existsSync(`${stateFile}.log`)
      ? fs.readFileSync(`${stateFile}.log`, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown[])
      : [];
  return { dir, project, calls, connection };
}

describe.skipIf(!hasPython)("main timeline stills", () => {
  it("takes stills spread over the main timeline for a thumbnail, and puts the timeline and playhead back", async () => {
    const { connection, project, dir, calls } = setup({ ...STATE, project: { ...STATE.project, current: "AI - Cut" } });
    recordOrigin(project, "t2", { id: "t1", name: "Edit" });
    const stills = path.join(dir, "stills");
    fs.mkdirSync(stills);
    // "AI - Cut" is open, a new version of the main timeline "Edit".
    const taken = await mainTimelineStills(connection, project, stills, 6);
    expect(taken.timeline).toBe("Edit");
    expect(taken.files.map((file) => path.relative(stills, file))).toEqual(["frame-0-90004.jpg", "frame-1-90012.jpg", "frame-2-90020.jpg", "frame-3-90029.jpg", "frame-4-90037.jpg", "frame-5-90045.jpg"]);
    for (const file of taken.files) expect(fs.statSync(file).size).toBeGreaterThan(0);
    // Edit is 50 frames from 90000 at 25 fps: the middle of each sixth, big enough for a thumbnail, and nothing moved.
    expect(calls().filter((call) => call[0] === "ExportFrame")).toEqual(
      [4, 12, 20, 29, 37, 45].map((offset) => ["ExportFrame", "Edit", offset, { outputType: "file", maxDimension: 1920, quality: 90 }]),
    );
    expect(calls().filter((call) => call[0] === "SetCurrentTimecode" || call[0] === "SetCurrentTimeline")).toEqual([]);
  });

  it("takes a thumbnail's stills at the playhead on a Resolve without ExportFrame, and puts the timeline and playhead back", async () => {
    const { connection, project, dir, calls } = setup({ ...STATE, resolve_before_21_1_2: true, project: { ...STATE.project, current: "AI - Cut" } });
    recordOrigin(project, "t2", { id: "t1", name: "Edit" });
    const stills = path.join(dir, "stills");
    fs.mkdirSync(stills);
    const taken = await mainTimelineStills(connection, project, stills, 6);
    expect(taken.files.map((file) => path.relative(stills, file))).toEqual(["frame-0-90004.png", "frame-1-90012.png", "frame-2-90020.png", "frame-3-90029.png", "frame-4-90037.png", "frame-5-90045.png"]);
    // The middle of each sixth, then the playhead back where it was.
    expect(calls().filter((call) => call[0] === "SetCurrentTimecode").map((call) => call[2])).toEqual([
      "01:00:00:04",
      "01:00:00:12",
      "01:00:00:20",
      "01:00:01:04",
      "01:00:01:12",
      "01:00:01:20",
      "01:00:00:00",
    ]);
    expect(calls().filter((call) => call[0] === "SetCurrentTimeline")).toEqual([
      ["SetCurrentTimeline", "Edit"],
      ["SetCurrentTimeline", "AI - Cut"],
    ]);
    // With the main timeline open, its stills are its own.
    expect((await mainTimelineStills(setup().connection, project, stills, 1)).timeline).toBe("Edit");
  });
});
