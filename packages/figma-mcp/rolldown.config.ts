import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { defineConfig } from "rolldown";

const dist = path.join(import.meta.dirname, "dist");
const ws = path.dirname(createRequire(import.meta.url).resolve("ws/package.json"));

// One file with ws inside and no dependencies, so installing it from Git needs no build, and ws's license beside it.
// The plugin's source goes next to it too, where the server reads it to write the plugin for Figma.
export default defineConfig({
  input: path.join(import.meta.dirname, "src", "server.ts"),
  platform: "node",
  output: { file: path.join(dist, "figma-mcp.js"), format: "esm", codeSplitting: false, banner: "#!/usr/bin/env node" },
  plugins: [
    {
      name: "plugin",
      writeBundle() {
        fs.mkdirSync(path.join(dist, "plugin"), { recursive: true });
        for (const file of ["code.ts", "ui.html"]) fs.copyFileSync(path.join(import.meta.dirname, "src", "plugin", file), path.join(dist, "plugin", file));
        fs.copyFileSync(path.join(ws, "LICENSE"), path.join(dist, "ws.LICENSE"));
      },
    },
  ],
});
