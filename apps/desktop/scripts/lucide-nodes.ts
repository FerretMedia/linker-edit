import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import type { LucideNode } from "virtual:lucide-nodes";

const MODULE = "virtual:lucide-nodes";

/** Every Lucide icon's shapes by the icon's name, and the older names some icons still go by. */
export function readLucideNodes(): { nodes: Record<string, LucideNode>; aliases: Record<string, string> } {
  const dir = path.dirname(fileURLToPath(import.meta.resolve("@lucide/svelte/icons/folder")));
  const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");
  const nodes: Record<string, LucideNode> = {};
  const aliases: Record<string, string> = {};
  const files = fs.readdirSync(dir).map((file) => path.parse(file));
  for (const { base: file, name, ext } of files.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (ext === ".svelte") {
      const data = /export const __iconData = (\{.*\});/.exec(read(file))?.[1];
      if (!data) throw new Error(`No icon data in @lucide/svelte's ${file}: its format changed.`);
      nodes[name] = (JSON.parse(data) as { node: LucideNode }).node;
    } else if (ext === ".js" && name !== "index") {
      const icon = /from "\.\/([\w-]+)\.svelte"/.exec(read(file))?.[1];
      if (icon && icon !== name) aliases[name] = icon;
    }
  }
  return { nodes, aliases };
}

/**
 * The whole icon set as one module of data. Importing it from "@lucide/svelte" compiles 2,000 components, once for the
 * browser and once for SvelteKit's server build: most of what a build did.
 */
export function lucideNodes(): Plugin {
  return {
    name: "lucide-nodes",
    resolveId: (id) => (id === MODULE ? `\0${MODULE}` : undefined),
    load(id) {
      if (id !== `\0${MODULE}`) return;
      const { nodes, aliases } = readLucideNodes();
      return `export const nodes = ${JSON.stringify(nodes)};\nexport const aliases = ${JSON.stringify(aliases)};`;
    },
  };
}
