// The Figma plugin as Figma imports it: a folder with manifest.json, code.js and ui.html, written with this server's
// name, port and a token only this computer knows. The user imports it once in Figma desktop (Plugins, Development,
// Import plugin from manifest). Figma reads the folder each time the plugin starts, so a new release or port takes
// effect at the next start.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as path from "node:path";

// Next to this file in the source, and next to the bundle in a build: each build copies it there.
const SOURCE = path.join(import.meta.dirname, "plugin");
const TOKEN_FILE = "token";

/** Who the plugin connects to, as Figma lists it: Linker-Edit, or figma-mcp on its own. */
export interface FigmaPluginName {
  name: string;
  id: string;
}

export const LINKER_EDIT_PLUGIN: FigmaPluginName = { name: "Linker-Edit", id: "linker-edit" };

function figmaManifest(port: number, { name, id }: FigmaPluginName) {
  const server = [`ws://localhost:${port}`];
  return {
    name,
    id,
    api: "1.0.0",
    main: "code.js",
    ui: "ui.html",
    editorType: ["figma"],
    documentAccess: "dynamic-page",
    // figma.fileKey, so Linker-Edit can open the file: Figma gives it to plugins in development that ask for this.
    enablePrivatePluginApi: true,
    networkAccess: {
      allowedDomains: server,
      devAllowedDomains: server,
      reasoning: `Connects to ${name} on this computer, which sends its agent's changes to this file.`,
    },
  };
}

/** The token the plugin opens /figma with: made once, and kept in the plugin's folder so a restart keeps it. */
function tokenIn(dir: string): string {
  const file = path.join(dir, TOKEN_FILE);
  try {
    const kept = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{48}$/.test(kept)) return kept;
  } catch {
    // Made below.
  }
  const token = randomBytes(24).toString("hex");
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  return token;
}

/** Writes the plugin into dir for this server, leaving files that are already right as they are; its token. */
export function writeFigmaPlugin(dir: string, { port, version, plugin = LINKER_EDIT_PLUGIN }: { port: number; version: string; plugin?: FigmaPluginName }): string {
  fs.mkdirSync(dir, { recursive: true });
  const token = tokenIn(dir);
  const ui = fs
    .readFileSync(path.join(SOURCE, "ui.html"), "utf8")
    .replace("__PORT__", String(port))
    .replace("__TOKEN__", JSON.stringify(token))
    .replace("__VERSION__", JSON.stringify(version))
    .replace("__NAME__", JSON.stringify(plugin.name));
  const files: Record<string, string> = {
    "manifest.json": `${JSON.stringify(figmaManifest(port, plugin), null, 2)}\n`,
    "code.js": stripTypeScriptTypes(fs.readFileSync(path.join(SOURCE, "code.ts"), "utf8")),
    "ui.html": ui,
  };
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text);
  }
  return token;
}
