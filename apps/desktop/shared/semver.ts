interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const NUMERIC = /^\d+$/;

function parseSemver(raw: string): ParsedSemver | null {
  const withoutBuild = raw.trim().replace(/^v/, "").split("+", 1)[0] ?? "";
  const [main = "", ...preParts] = withoutBuild.split("-");
  const parts = main.split(".");
  if (parts.length !== 3 || !parts.every((part) => NUMERIC.test(part))) return null;
  const [major, minor, patch] = parts.map((part) => Number.parseInt(part, 10)) as [number, number, number];
  const pre = preParts.join("-");
  return {
    major,
    minor,
    patch,
    prerelease: pre ? pre.split(".").filter(Boolean) : [],
  };
}

function compareIdentifier(left: string, right: string): number {
  const leftNum = NUMERIC.test(left);
  const rightNum = NUMERIC.test(right);
  if (leftNum && rightNum) {
    const a = BigInt(left);
    const b = BigInt(right);
    return a === b ? 0 : a < b ? -1 : 1;
  }
  if (leftNum) return -1;
  if (rightNum) return 1;
  return left === right ? 0 : left < right ? -1 : 1;
}

/** Compares two semver strings (`-1`, `0`, or `1`). Returns `0` if either cannot be parsed. */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const count = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < count; index += 1) {
    const l = left.prerelease[index];
    const r = right.prerelease[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const diff = compareIdentifier(l, r);
    if (diff !== 0) return diff;
  }
  return 0;
}
