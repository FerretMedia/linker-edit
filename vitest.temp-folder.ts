import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Every test's temp folders go in one folder, removed after the run: a run makes hundreds, and /tmp fills up. */
export default function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-tests-"));
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = dir;
  return () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      // Windows keeps a folder that a process still has open; that is no failed test.
      console.warn(`Couldn't remove ${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}
