import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "rolldown";
import pkg from "./package.json" with { type: "json" };

const external = Object.keys(pkg.dependencies).map((name) => new RegExp(`^${name}(/|$)`));

// The GIMP worker runs bridge.py, the Figma plugin is written from its source, and Resolve is sent the Python scripts,
// from next to the bundle they're in.
const assets = {
  name: "assets",
  writeBundle() {
    const from = (specifier: string) => fileURLToPath(import.meta.resolve(specifier));
    fs.copyFileSync(from("@linker-edit/gimp-mcp/bridge.py"), "dist/bridge.py");
    fs.mkdirSync("dist/plugin", { recursive: true });
    for (const file of ["code.ts", "ui.html"]) fs.copyFileSync(from(`@linker-edit/figma-mcp/plugin/${file}`), `dist/plugin/${file}`);
    fs.cpSync(path.dirname(from("@linker-edit/resolve-mcp/scripts/common.py")), "dist/scripts", { recursive: true });
  },
};

// Node won't strip TypeScript types inside node_modules, so the npm package runs these bundles.
export default defineConfig([
  {
    input: "server/cli.ts",
    platform: "node",
    external,
    plugins: [assets],
    output: { file: "dist/linker-edit.js", format: "esm", codeSplitting: false },
  },
  // The desktop window, which Electron runs.
  {
    input: "desktop/main.ts",
    platform: "node",
    external,
    output: { file: "dist/desktop.js", format: "esm", codeSplitting: false },
  },
  // Storage's folder walks run on a thread of their own (server/storage/storage.ts).
  {
    input: "server/storage/walkWorker.ts",
    platform: "node",
    external,
    output: { file: "dist/storage-walk.js", format: "esm", codeSplitting: false },
  },
  // The agents' "linker" MCP server runs as its own process.
  {
    input: "server/agents/linkerMcp.ts",
    platform: "node",
    external,
    output: { file: "dist/linker-mcp.js", format: "esm", codeSplitting: false },
  },
  // And their "linker_cool" MCP server, Linker's own tools.
  {
    input: "server/agents/linkerAccountMcp.ts",
    platform: "node",
    external,
    output: { file: "dist/linker-account-mcp.js", format: "esm", codeSplitting: false },
  },
]);
