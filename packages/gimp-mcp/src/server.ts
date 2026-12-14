// gimp-mcp: Linker-Edit's graphic tools as an MCP server of their own, for Claude Code, Codex, T3 Code or any agent.
// It works in one folder, the one named after it or else the one it starts in. GIMP starts with the first tool call
// and stops when the agent does.
import * as fs from "node:fs";
import * as path from "node:path";
import { createGimp } from "./gimp.ts";
import { serveMcp } from "./mcp.ts";
import { templatesIn } from "./templates.ts";
import { GRAPHIC_TOOLS } from "./tools.ts";

// One folder up from src/ and dist/ alike. A release writes its version there, outside the bundle.
const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
const dir = path.resolve(process.argv[2] ?? ".");
const templates = path.join(dir, "templates");

const INSTRUCTIONS = `These tools make and change graphics in GIMP: thumbnails, social posts, banners. They work in ${dir}: graphics/<name>.xcf are the GIMP files (each tool that changes one saves it, so the user can open it in their own GIMP), renders/<name>.png your latest look at each, exports/ the files to upload, and templates/ the GIMP files a graphic can start from.

1. Read a graphic's layers (graphic_layers) before you change it. Its text layers are the words to change; layers named like {photo} are slots for place_image.
2. Before you make a graphic, look for a template that fits (list_templates). graphic_new with template copies it in, and the template stays as it is.
3. Render (render, with small for a thumbnail) and look at the result before you export. Fix what you see and render again.
4. Export (export) once the render looks right, as PNG unless the user asks for another format. A YouTube thumbnail stays under 2 MB: export it with max_bytes 2000000.`;

// Linker-Edit's own speaks of brands and series.
const LIST_TEMPLATES =
  "The templates a graphic here can start from: the GIMP files in templates/. Each with its size, its layers (text layers with their words and font; image layers named like {photo} are slots for place_image) and a preview PNG, shown to you for the first 8. Start a graphic from one with graphic_new and template set to its name.";

const gimp = createGimp();

// The exit handlers stop GIMP, and a signal skips them unless it exits.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));

await serveMcp({
  name: "gimp",
  version,
  instructions: INSTRUCTIONS,
  tools: GRAPHIC_TOOLS.map(({ name, description, inputSchema, annotations }) => ({
    name,
    description: name === "list_templates" ? LIST_TEMPLATES : description,
    inputSchema,
    annotations,
  })),
  call: (name, input) =>
    gimp.run(name, input, {
      projectDir: dir,
      templates: templatesIn({ label: "templates", dir: templates }),
      noTemplates: `Put GIMP files (.xcf) in ${templates} to have some.`,
    }),
});
process.exit(0);
