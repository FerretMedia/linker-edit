import * as fs from "node:fs";
import * as path from "node:path";
import { defineConfig } from "rolldown";

const dist = path.join(import.meta.dirname, "dist");

// One file with no dependencies, so installing it from Git needs no build; bridge.py goes next to it, where GIMP reads it.
export default defineConfig({
  input: path.join(import.meta.dirname, "src", "server.ts"),
  platform: "node",
  output: { file: path.join(dist, "gimp-mcp.js"), format: "esm", codeSplitting: false, banner: "#!/usr/bin/env node" },
  plugins: [{ name: "bridge", writeBundle: () => fs.copyFileSync(path.join(import.meta.dirname, "src", "bridge.py"), path.join(dist, "bridge.py")) }],
});
