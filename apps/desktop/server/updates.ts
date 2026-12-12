import * as fs from "node:fs";
import * as path from "node:path";
import { npmTag } from "#shared/release-name.ts";
import { APP_ROOT } from "./config.ts";

const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8")) as { name: string; version: string };

/** A checkout says 0.0.0; releases are 0.8.0 or 0.9.0-nightly.20261212.1430, stamped when they're published. People
 * see the release name instead, 0.8.0 or Nightly 2026.12.12: see shared/release-name.ts. */
export const VERSION = pkg.version;

export { isNewer } from "#shared/release-name.ts";

/** The latest version of this one's channel on npm, or null when the registry can't be reached. */
export async function latestVersion(): Promise<string | null> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${pkg.name}/${npmTag(VERSION)}`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    return ((await response.json()) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}
