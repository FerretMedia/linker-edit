import { expect, it } from "vitest";
import { readLucideNodes } from "../../scripts/lucide-nodes.ts";
import { iconByName } from "./lucideIcons.ts";

const lucide = readLucideNodes();

it("finds a saved icon by today's name, an older Lucide name, and the spelling the picker saved before", () => {
  expect(lucide.nodes["grid-2x2"]).toBeDefined();
  expect(iconByName(lucide, "grid-2x-2")).toBe(lucide.nodes["grid-2x2"]);
  expect(iconByName(lucide, "code-2")).toBe(lucide.nodes["code-xml"]);
  expect(iconByName(lucide, "no-such-icon")).toBeUndefined();
});
