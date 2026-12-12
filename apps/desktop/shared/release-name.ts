// Linker-Edit ships on two channels, like T3 Code:
//
// - Stable: numbered releases, 0.8.0, made by hand.
// - Nightly: a build of main on each day it changed, named by its day: Nightly 2026.12.12. Its version is the next
//   stable's with the day and UTC time after it, 0.9.0-nightly.20261212.1430, so it sorts after the stable release
//   before it and before the next one. A day has one nightly; one made later that day replaces it, with a later time.
//
// A checkout says 0.0.0. Releases before there were channels were versioned by their time, 2026.1206.2108, and named by
// their day, 2026.12.06.

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-nightly\.(\d{4})(\d{2})(\d{2})\.(\d+))?$/;
const DATED = /^(\d{4})\.(\d{1,2})(\d{2})\.\d+$/;

export type Channel = "stable" | "nightly";

export const channelOf = (version: string): Channel => (VERSION.exec(version)?.[4] ? "nightly" : "stable");

/** The npm dist-tag a version's channel publishes to: `npx linker-edit@<tag>`. */
export const npmTag = (version: string) => (channelOf(version) === "nightly" ? "nightly" : "latest");

/** What people see: 0.8.0, Nightly 2026.12.12, or a dated release's 2026.12.06. Anything else comes back as it is. */
export function releaseName(version: string): string {
  const nightly = VERSION.exec(version);
  if (nightly?.[4]) return `Nightly ${nightly[4]}.${nightly[5]}.${nightly[6]}`;
  const dated = DATED.exec(version);
  if (dated) return `${dated[1]}.${dated[2]!.padStart(2, "0")}.${dated[3]}`;
  return version;
}

/** Where to download a version's channel by hand: the newest stable release, or every release for nightlies. */
export const releasesUrl = (version: string) =>
  `https://github.com/FerretMedia/linker-edit/releases${channelOf(version) === "nightly" ? "" : "/latest"}`;

/** Whether version a comes after version b. A stable release comes after the nightlies of its own number. */
export function isNewer(a: string, b: string): boolean {
  const order = (version: string) => {
    const match = VERSION.exec(version);
    if (!match) return [0, 0, 0, 0, 0];
    const [, major, minor, patch, year, month, day, time] = match;
    return [Number(major), Number(minor), Number(patch), year ? Number(`${year}${month}${day}`) : Infinity, time ? Number(time) : Infinity];
  };
  const x = order(a);
  const y = order(b);
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return x[i]! > y[i]!;
  }
  return false;
}
