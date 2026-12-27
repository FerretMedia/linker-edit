import * as path from "node:path";
import { E2E_DIR } from "./place.ts";

/** The servers' home folder, where folder pickers start: an empty one, as reading the developer's own can take seconds. */
export const E2E_HOME = path.join(E2E_DIR, "home");
/** For a server's env; Windows reads USERPROFILE. */
export const HOME_ENV = { HOME: E2E_HOME, USERPROFILE: E2E_HOME };
