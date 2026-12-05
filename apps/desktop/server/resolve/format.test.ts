import { describe, expect, it } from "vitest";
import { briefFormat, withFormatWarning } from "./format.ts";

const brand = "# Ferret Media\n\n## Who\n\nA vertical-first channel, shot at 1920x1080 on set.\n\n## Must\n\n- 9:16.\n- Loudness -14 LUFS.\n";
const series = "## Must\n\n- 1080 × 1920, 25 fps.\n- Under 60 s.\n\n## Cutting\n\n- 30 fps footage is fine.\n";
const timeline = (width: number, height: number, frame_rate: number) => JSON.stringify({ id: "t9", name: "AI - Edit copy", width: String(width), height: String(height), frame_rate });

describe("the format a brief asks for", () => {
  it("is read from the Must lines, the nearest brief's first", () => {
    expect(briefFormat([brand, series])).toEqual({ size: { width: 1080, height: 1920 }, fps: 25 });
    expect(briefFormat([brand])).toEqual({ size: { ratio: 9 / 16 }, fps: null });
    expect(briefFormat(["## Must\n\n- Frame rate: 59.94, 4:5.\n- Ends by 1:00."])).toEqual({ size: { ratio: 4 / 5 }, fps: 59.94 });
    expect(briefFormat(["## Look\n\n1080 × 1920 at 25 fps", ""])).toBeNull();
  });

  it("is said with what to pass when a new or copied timeline isn't in it", () => {
    const copied = JSON.parse(withFormatWarning("duplicate_timeline", timeline(1920, 1080, 30), [brand, series]));
    expect(copied).toMatchObject({ id: "t9", format_warning: expect.stringContaining("1920 × 1080 at 30 fps") });
    expect(copied.format_warning).toMatch(/1080 × 1920 at 25 fps/);
    expect(copied.format_warning).toMatch(/create_timeline with width 1080, height 1920 and frame_rate 25, then add_clips/);
    expect(JSON.parse(withFormatWarning("duplicate_timeline", timeline(1920, 1080, 25), [brand, series])).format_warning).toMatch(/reframe/);
    expect(JSON.parse(withFormatWarning("create_timeline", timeline(1080, 1920, 30), [series])).format_warning).toMatch(/create_timeline again with frame_rate 25\./);
  });

  it("says nothing when the timeline is in it, or the brief gives none", () => {
    expect(withFormatWarning("create_timeline", timeline(1080, 1920, 25), [brand, series])).toBe(timeline(1080, 1920, 25));
    expect(withFormatWarning("create_timeline", timeline(1080, 1920, 30), [brand])).toBe(timeline(1080, 1920, 30));
    expect(withFormatWarning("duplicate_timeline", timeline(1920, 1080, 30), [])).toBe(timeline(1920, 1080, 30));
    expect(withFormatWarning("get_timeline", timeline(1920, 1080, 30), [series])).toBe(timeline(1920, 1080, 30));
  });
});
