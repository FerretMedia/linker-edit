import { describe, expect, it } from "vitest";
import { channelOf, isNewer, releaseName } from "#shared/release-name.ts";
import { checkStable, latestNightly, latestStable, nextStable, nightlyVersion } from "./release-version.ts";

const DATED = ["v2026.11.14", "v2026.11.19", "v2026.12.01", "v2026.12.06"];

describe("stable versions", () => {
  it("start at 0.7.0, after the dated releases", () => {
    expect(nextStable(DATED)).toBe("0.7.0");
    expect(latestStable(DATED).tag).toBe("v2026.12.06");
  });

  it("go one minor up from the newest stable tag", () => {
    const tags = [...DATED, "v0.8.0", "v0.10.0", "v0.9.0", "v0.10.0-nightly.20261220.5"];
    expect(latestStable(tags)).toEqual({ version: "0.10.0", tag: "v0.10.0" });
    expect(nextStable(tags)).toBe("0.11.0");
  });

  it("asked for by hand, must come after the newest", () => {
    const tags = [...DATED, "v0.8.0"];
    expect(checkStable("0.8.1", tags)).toBeNull();
    expect(checkStable("1.0.0", tags)).toBeNull();
    expect(checkStable("0.8.0", tags)).toMatch("doesn't come after 0.8.0");
    expect(checkStable("0.9", tags)).toMatch("isn't a version");
    expect(checkStable("0.9.0-beta", tags)).toMatch("isn't a version");
  });
});

describe("nightly versions", () => {
  it("are the next stable's, then the UTC day and time", () => {
    expect(nightlyVersion(DATED, new Date("2026-12-12T14:30:59Z"))).toBe("0.7.0-nightly.20261212.1430");
    expect(nightlyVersion([...DATED, "v0.8.0"], new Date("2027-01-05T00:05:00Z"))).toBe("0.9.0-nightly.20270105.5");
  });

  it("sort after the stable before them, before the next, and by day and time", () => {
    const nightly = nightlyVersion([...DATED, "v0.8.0"], new Date("2026-12-12T14:30:00Z"));
    expect(isNewer(nightly, "0.8.0")).toBe(true);
    expect(isNewer("0.9.0", nightly)).toBe(true);
    expect(isNewer(nightly, "0.9.0-nightly.20261212.959")).toBe(true);
    expect(isNewer("0.9.0-nightly.20261301.0", nightly)).toBe(true);
    expect(isNewer(nightly, nightly)).toBe(false);
  });

  it("come after the dated releases only in name: those apps update by hand once", () => {
    expect(isNewer("0.8.0", "2026.1206.2108")).toBe(false);
  });

  it("find the newest nightly tag to skip a day main didn't change", () => {
    expect(latestNightly(DATED)).toBeNull();
    expect(latestNightly([...DATED, "v0.8.0-nightly.20261212.1430", "v0.9.0-nightly.20261213.5", "v0.8.0"])).toBe("v0.9.0-nightly.20261213.5");
  });
});

describe("releaseName", () => {
  it("is the number for stable, the day for nightly and for dated releases", () => {
    expect(releaseName("0.8.0")).toBe("0.8.0");
    expect(releaseName("0.8.0-nightly.20261212.1430")).toBe("Nightly 2026.12.12");
    expect(releaseName("2026.1107.0")).toBe("2026.11.07");
    expect(releaseName("2027.105.2359")).toBe("2027.01.05");
    expect(releaseName("0.0.0")).toBe("0.0.0");
  });

  it("knows the channel", () => {
    expect(channelOf("0.8.0-nightly.20261212.1430")).toBe("nightly");
    expect(channelOf("0.8.0")).toBe("stable");
  });
});
