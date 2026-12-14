import * as fs from "node:fs";
import * as path from "node:path";
import { defineConfig } from "rolldown";

const dist = path.join(import.meta.dirname, "dist");

// One file with no dependencies, so installing it from Git needs no build; the Python scripts it sends Resolve go next
// to it, where it reads them.
export default defineConfig({
  input: path.join(import.meta.dirname, "src", "server.ts"),
  platform: "node",
  output: { file: path.join(dist, "resolve-mcp.js"), format: "esm", codeSplitting: false, banner: "#!/usr/bin/env node" },
  plugins: [{ name: "scripts", writeBundle: () => fs.cpSync(path.join(import.meta.dirname, "src", "scripts"), path.join(dist, "scripts"), { recursive: true }) }],
});
