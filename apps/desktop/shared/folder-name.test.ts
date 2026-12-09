import { expect, it } from "vitest";
import { folderName } from "./folder-name.ts";

// Windows drops a trailing dot or space from a folder's name, so a name never ends in one.
it.each([
  ["Final v2. ", "Final v2"],
  ["...", "Project"],
  // Cut to 60 characters, a long name must not end where the cut leaves a space.
  [`${"a".repeat(59)} b`, "a".repeat(59)],
])("folderName(%j) is %j", (name, folder) => {
  expect(folderName(name)).toBe(folder);
});
