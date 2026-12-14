import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { enlargement, frameClip, inputSizing, parseResolution, SHAPES } from "./reframe.ts";
import { runResolveTool } from "./run.ts";
import { fakeConnection } from "./testing.ts";

const HD = { width: 1920, height: 1080 };
const UHD = { width: 3840, height: 2160 };
const FOUR_THREE = { width: 1440, height: 1080 };
const PHONE = { width: 1080, height: 1920 };

describe("frameClip", () => {
  // Fitted, a 16:9 picture is 1080 wide in a 1080 × 1920 frame; filling its height takes (16/9)² ≈ 3.1605 times that.
  it("zooms 16:9 to fill a vertical frame, at 1080p and 4K alike", () => {
    for (const source of [HD, UHD]) {
      expect(frameClip(source, SHAPES.vertical, "scaleToFit")).toEqual({ ZoomX: 3.1605, ZoomY: 3.1605, Pan: 0, Tilt: 0 });
      expect(frameClip(source, SHAPES.vertical, "scaleToCrop")).toEqual({ ZoomX: 1, ZoomY: 1, Pan: 0, Tilt: 0 });
    }
  });

  it("zooms 4:3 less than 16:9, and 16:9 into a square by 16/9", () => {
    expect(frameClip(FOUR_THREE, SHAPES.vertical, "scaleToFit")).toMatchObject({ ZoomX: 2.3704, ZoomY: 2.3704 });
    expect(frameClip(HD, SHAPES.square, "scaleToFit")).toMatchObject({ ZoomX: 1.7778, ZoomY: 1.7778 });
  });

  it("zooms a picture Resolve leaves at its own size, or stretches, back to filling without distortion", () => {
    expect(frameClip(UHD, SHAPES.vertical, "centerCrop")).toMatchObject({ ZoomX: 0.8889, ZoomY: 0.8889 });
    // Stretched, 1920 × 1080 becomes 1080 × 1920: the width needs 1920/1080 ÷ 1080/1920 more, the height none.
    expect(frameClip(HD, SHAPES.vertical, "stretch")).toMatchObject({ ZoomX: 3.1605, ZoomY: 1 });
  });

  // Filled, 16:9 is 3413⅓ timeline pixels wide in a 1080 wide frame: 1166⅔ to spare each side.
  it("moves the subject to the middle, as far as the picture reaches", () => {
    expect(frameClip(HD, SHAPES.vertical, "scaleToCrop", { x: 0.25, y: 0.5 })).toMatchObject({ Pan: 853.33, Tilt: 0 });
    expect(frameClip(UHD, SHAPES.vertical, "scaleToFit", { x: 0.75, y: 0.2 })).toMatchObject({ Pan: -853.33, Tilt: 0 });
    expect(frameClip(HD, SHAPES.vertical, "scaleToCrop", { x: 0, y: 0.5 })).toMatchObject({ Pan: 1166.67 });
    expect(frameClip(HD, SHAPES.vertical, "scaleToCrop", { x: 1, y: 0.5 })).toMatchObject({ Pan: -1166.67 });
  });

  it("tilts when the picture is taller than the frame: up is positive", () => {
    // A phone picture in a square: 1920 tall in a 1080 frame, 420 to spare above and below.
    expect(frameClip(PHONE, SHAPES.square, "scaleToCrop", { x: 0.5, y: 0.3 })).toEqual({ ZoomX: 1, ZoomY: 1, Pan: 0, Tilt: -384 });
    expect(frameClip(PHONE, SHAPES.square, "scaleToCrop", { x: 0.5, y: 0.95 })).toMatchObject({ Tilt: 420 });
  });
});

describe("enlargement", () => {
  it("is above 1 for 1080p in a vertical frame, and below for 4K", () => {
    expect(enlargement(HD, SHAPES.vertical)).toBeCloseTo(1920 / 1080);
    expect(enlargement(UHD, SHAPES.vertical)).toBeCloseTo(1920 / 2160);
  });
});

describe("Resolve's values", () => {
  it("reads a clip's resolution, and none for a title", () => {
    expect(parseResolution("3840x2160")).toEqual(UHD);
    expect(parseResolution(" 1080 X 1920 ")).toEqual(PHONE);
    expect(parseResolution("")).toBeNull();
    expect(parseResolution(undefined)).toBeNull();
    expect(parseResolution("0x0")).toBeNull();
  });

  it("takes Resolve's default sizing when the timeline reports none it knows", () => {
    expect(inputSizing("scaleToCrop")).toBe("scaleToCrop");
    expect(inputSizing(null)).toBe("scaleToFit");
    expect(inputSizing("toString")).toBe("scaleToFit");
  });
});

// The copy's clips have ids of their own; the agent names them by the original's, from get_timeline.
describe("reframe on a copy", () => {
  const clip = (id: string, start: number, resolution: string) => ({ id: `${id}-copy`, source_id: id, name: `${id}.mov`, track: 1, start, end: start + 10, resolution });
  const RESULTS: Record<string, unknown> = {
    reframe_prepare: {
      id: "t9",
      name: "AI - Edit vertical",
      width: "1080",
      height: "1920",
      sizing: "scaleToCrop",
      in_place: false,
      copied_from: { id: "t1", name: "Edit" },
      clips: [clip("a", 0, "3840x2160"), clip("b", 10, "1920x1080")],
    },
    reframe_apply: { refused: [] },
    smart_reframe_start: { ok: true, status: { JobStatus: "Analyzing" } },
    smart_reframe_status: { JobStatus: "Failed", Error: "No subject found." },
    timeline_stills: { timeline: "AI - Edit vertical", stills: [] },
  };

  it("places every clip of the copy, by the original's ids, and says where Smart Reframe failed", async () => {
    const { connection, scripts } = fakeConnection({ script: (name) => RESULTS[name] });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-reframe-"));
    const result = await runResolveTool(connection, "reframe", { timeline: "Edit", clips: [{ id: "a", x: 0.75 }] }, { dir, framesRoot: dir, pollMs: 1 });
    expect(scripts.find((script) => script.name === "reframe_apply")!.args).toEqual({
      timeline: "t9",
      clips: [
        { id: "a-copy", properties: { ZoomX: 1, ZoomY: 1, Pan: -853.33, Tilt: 0 } },
        { id: "b-copy", properties: { ZoomX: 1, ZoomY: 1, Pan: 0, Tilt: 0 } },
      ],
    });
    expect(scripts.filter((script) => script.name === "smart_reframe_start").map((script) => script.args)).toEqual([{ timeline: "t9", item_id: "b-copy" }]);
    expect(JSON.parse(result.text)).toMatchObject({
      timeline: "AI - Edit vertical",
      copied_from: { id: "t1", name: "Edit" },
      clips: [
        { id: "a-copy", placed: "subject" },
        { id: "b-copy", placed: "middle", error: "Smart Reframe: No subject found." },
      ],
    });
  });
});
