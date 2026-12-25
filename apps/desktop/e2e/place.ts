import { createHash } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";

// Where this checkout's e2e run lives. The ports and the folder follow from the checkout's path, so agents testing in
// several worktrees at once don't wait for each other's ports or empty each other's folder.
const slot = createHash("sha256").update(import.meta.dirname).digest().readUInt32BE() % 1800;

/** The app's workspace, projects and tools. A spec's own server gets `${E2E_DIR}-<name>`. */
export const E2E_DIR = path.join(os.tmpdir(), `linker-edit-e2e-${slot}`);

// 11000 to 28999: under the ports systems hand out by themselves, and past 10080, which Chromium refuses.
const port = (nth: number) => 11_000 + slot * 10 + nth;
export const PORTS = {
  app: port(0),
  linker: port(1),
  google: port(2),
  questions: port(3),
  addProject: port(4),
  training: port(5),
  roles: port(6),
  thumbnail: port(7),
};
