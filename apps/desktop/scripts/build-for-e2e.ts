// Builds the app for the e2e tests (playwright.config.ts), unless build/ was made from this same source.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const APP = path.dirname(import.meta.dirname);
const ROOT = path.resolve(APP, "../..");
// In build/, which every build empties: a build made any other way leaves no mark, so it's never taken for this one.
const MARK = path.join(APP, "build", ".e2e-source");

/** A hash of all a build can read: the app and the packages without their tests, and the installed dependencies. */
function source(): string {
  const inputs = ["apps/desktop", "packages", "package.json", ":!apps/desktop/e2e", ":!*.test.ts"];
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...inputs], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = [...new Set(listed.split("\0").filter(Boolean)), "node_modules/.package-lock.json"].sort();
  const hash = createHash("sha256").update(process.version);
  for (const file of files) {
    const at = path.join(ROOT, file);
    // Git still lists a deleted file until the deletion is staged.
    const content = fs.existsSync(at) ? fs.readFileSync(at) : null;
    hash.update(`\0${file}\0${content?.length ?? "deleted"}\0`).update(content ?? "");
  }
  return hash.digest("hex");
}

const now = source();
if (fs.existsSync(MARK) && fs.readFileSync(MARK, "utf8") === now) {
  console.log("build/ is up to date.");
} else {
  execFileSync("npm", ["run", "build"], { cwd: APP, stdio: "inherit", shell: process.platform === "win32" });
  fs.writeFileSync(MARK, now);
}
