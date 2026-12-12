// Picks the release's version for the release workflow, from the repository's tags. See shared/release-name.ts.
//
//   node scripts/release-version.ts nightly [--scheduled]
//   node scripts/release-version.ts stable [version]
//
// Prints `version=…`, `name=…`, `tag=…`, `day=…` (a nightly's, for replacing that day's earlier one) and `previous=…`
// (the stable tag the notes start from) lines for $GITHUB_OUTPUT. A scheduled nightly prints `skip=true` instead when
// main hasn't changed since the last nightly.
import { execFileSync } from "node:child_process";
import { isNewer, releaseName } from "#shared/release-name.ts";

const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;
const NIGHTLY = /^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;
// The releases before there were channels, 2026.11.14 to 2026.12.06, come before the first stable release, 0.7.0.
const BEFORE_CHANNELS = { version: "0.6.0", tag: "v2026.12.06" };

/** The newest stable release's version and tag. Tags of releases before there were channels, v2026.12.06, don't count. */
export function latestStable(tags: string[]): { version: string; tag: string } {
  const stable = tags.filter((tag) => STABLE.exec(tag) && Number(STABLE.exec(tag)![1]) < 1000).map((tag) => ({ version: tag.slice(1), tag }));
  return stable.reduce((newest, release) => (isNewer(release.version, newest.version) ? release : newest), BEFORE_CHANNELS);
}

/** The next stable release after the newest, one minor version up. */
export function nextStable(tags: string[]): string {
  const [major, minor] = latestStable(tags).version.split(".").map(Number) as [number, number];
  return `${major}.${minor + 1}.0`;
}

/** A nightly made at `date`: the next stable's version, then the UTC day and time, 0.8.0-nightly.20261108.1430. */
export function nightlyVersion(tags: string[], date: Date): string {
  const day = date.toISOString().slice(0, 10).replaceAll("-", "");
  return `${nextStable(tags)}-nightly.${day}.${date.getUTCHours() * 100 + date.getUTCMinutes()}`;
}

/** The newest nightly's tag, or null before the first. */
export function latestNightly(tags: string[]): string | null {
  return tags.filter((tag) => NIGHTLY.test(tag)).reduce<string | null>((newest, tag) => (!newest || isNewer(tag.slice(1), newest.slice(1)) ? tag : newest), null);
}

/** A stable version asked for by hand must be numbered like one and come after the newest. */
export function checkStable(version: string, tags: string[]): string | null {
  if (!STABLE.test(`v${version}`)) return `${version} isn't a version like 0.8.0.`;
  const latest = latestStable(tags).version;
  if (!isNewer(version, latest)) return `${version} doesn't come after ${latest}, the newest stable release.`;
  return null;
}

if (import.meta.main) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const tags = git("tag", "--list", "v*").split("\n").filter(Boolean);
  const [channel, arg] = process.argv.slice(2);
  const lines: Record<string, string> = {};
  if (channel === "nightly") {
    const last = latestNightly(tags);
    if (arg === "--scheduled" && last && git("rev-list", "-n", "1", last) === git("rev-parse", "HEAD")) {
      console.log("skip=true");
      process.exit(0);
    }
    lines.version = nightlyVersion(tags, new Date());
    lines.day = lines.version.split(".").at(-2)!;
  } else if (channel === "stable") {
    lines.version = arg || nextStable(tags);
    const problem = checkStable(lines.version, tags);
    if (problem) {
      console.error(problem);
      process.exit(1);
    }
    lines.previous = latestStable(tags).tag;
  } else {
    console.error("Usage: release-version nightly [--scheduled] | stable [version]");
    process.exit(1);
  }
  lines.name = releaseName(lines.version);
  lines.tag = `v${lines.version}`;
  for (const [key, value] of Object.entries(lines)) console.log(`${key}=${value}`);
}
