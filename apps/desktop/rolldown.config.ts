import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "rolldown";
import pkg from "./package.json" with { type: "json" };

const external = Object.keys(pkg.dependencies).map((name) => new RegExp(`^${name}(/|$)`));

// The GIMP worker runs bridge.py from next to the bundle it's in.
const bridge = { name: "bridge", writeBundle: () => fs.copyFileSync(fileURLToPath(import.meta.resolve("@linker-edit/gimp-mcp/bridge.py")), "dist/bridge.py") };

// Node won't strip TypeScript types inside node_modules, so the npm package runs these bundles.
export default defineConfig([
  {
    input: "server/cli.ts",
    platform: "node",
    external,
    plugins: [bridge],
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
