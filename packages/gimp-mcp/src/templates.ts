// Templates: GIMP files a graphic starts from, found by name in their folders. Each one's preview is a PNG GIMP renders
// at most PREVIEW_SIZE pixels wide and high, kept in .previews/ next to it with its size and layers until the file
// changes, so list_templates can show the agent what each one looks like.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** A folder of templates, and what to call it. */
export interface TemplateFolder {
  /** As in 'Series "Podcast"'. */
  label: string;
  dir: string;
}

/** A template: a GIMP file in a templates folder, named after it. */
export interface Template {
  /** Its file name without .xcf. */
  name: string;
  file: string;
  root: TemplateFolder;
}

const XCF = /\.xcf$/i;

/** The templates in one folder, by name. Files starting with a dot, such as an upload still coming in, aren't. */
export function templatesIn(root: TemplateFolder): Template[] {
  try {
    return fs
      .readdirSync(root.dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && XCF.test(entry.name) && !entry.name.startsWith("."))
      .map((entry) => ({ name: entry.name.slice(0, -".xcf".length), file: path.join(root.dir, entry.name), root }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** A template by name, in any case, with or without .xcf. */
export function findTemplate<T extends Pick<Template, "name">>(templates: readonly T[], name: string): T | undefined {
  const wanted = name.trim().replace(XCF, "").toLowerCase();
  return templates.find((template) => template.name.toLowerCase() === wanted);
}

/** Where a template's preview and what GIMP said about it are kept: in .previews/ next to it. */
export function templateCache(template: Pick<Template, "name" | "file">): [png: string, json: string] {
  const dir = path.join(path.dirname(template.file), ".previews");
  return [path.join(dir, `${template.name}.png`), path.join(dir, `${template.name}.json`)];
}

const PREVIEW_SIZE = 640;

/** A layer as bridge.py describes it: graphic_layers' shape. */
interface BridgeLayer {
  name: string;
  kind: "text" | "image" | "group";
  text?: string;
  font?: string;
  layers?: BridgeLayer[];
}

/** What bridge.py's preview op answers: the template's size and its layers, top first. */
interface BridgePreview {
  width: number;
  height: number;
  layers: BridgeLayer[];
}

export type RenderPreview = (args: { file: string; out: string; size: number }) => Promise<BridgePreview>;

/** One of a template's layers, a group's own after it: the words to change, and slots like {photo} to fill. */
interface TemplateLayer {
  name: string;
  kind: "text" | "image" | "group";
  text?: string;
  font?: string;
}

export interface TemplateInfo {
  width: number;
  height: number;
  layers: TemplateLayer[];
  /** The preview PNG. */
  preview: string;
  /** What it is of: the file's modified time and size when GIMP rendered it. */
  version: string;
}

// Bump when the kept file changes shape; another version is rendered again.
const CACHE_VERSION = 1;

interface CacheFile {
  version: number;
  of: string;
  width: number;
  height: number;
  layers: TemplateLayer[];
}

/** A file's modified time and size: when either changes, so does its preview. Null when it's gone. */
export function versionOf(file: string): string | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? `${Math.round(stat.mtimeMs)}-${stat.size}` : null;
}

const flat = (layers: BridgeLayer[]): TemplateLayer[] =>
  layers.flatMap(({ name, kind, text, font, layers: inside }) => [
    { name, kind, ...(text === undefined ? {} : { text }), ...(font === undefined ? {} : { font }) },
    ...flat(inside ?? []),
  ]);

/** The template's preview and layers when they are of the file as it is now; null when GIMP has to render them. */
export function cachedInfo(template: Template): TemplateInfo | null {
  const of = versionOf(template.file);
  const [png, json] = templateCache(template);
  if (!of || !fs.existsSync(png)) return null;
  try {
    const kept = JSON.parse(fs.readFileSync(json, "utf8")) as CacheFile;
    if (kept.version !== CACHE_VERSION || kept.of !== of) return null;
    return { width: kept.width, height: kept.height, layers: kept.layers, preview: png, version: of };
  } catch {
    return null;
  }
}

/** Renders the template's preview in GIMP and keeps it, with its size and layers. Each file is written whole and renamed in. */
export async function renderInfo(template: Template, render: RenderPreview): Promise<TemplateInfo> {
  const of = versionOf(template.file);
  if (!of) throw new Error(`There is no template at ${template.file}.`);
  const [png, json] = templateCache(template);
  fs.mkdirSync(path.dirname(png), { recursive: true });
  const temp = `${png}.${randomUUID()}`;
  try {
    // GIMP picks the format by the extension.
    const answer = await render({ file: template.file, out: `${temp}.png`, size: PREVIEW_SIZE });
    fs.renameSync(`${temp}.png`, png);
    const kept: CacheFile = { version: CACHE_VERSION, of, width: answer.width, height: answer.height, layers: flat(answer.layers) };
    fs.writeFileSync(`${temp}.json`, `${JSON.stringify(kept)}\n`);
    fs.renameSync(`${temp}.json`, json);
    return { width: kept.width, height: kept.height, layers: kept.layers, preview: png, version: of };
  } finally {
    fs.rmSync(`${temp}.png`, { force: true });
    fs.rmSync(`${temp}.json`, { force: true });
  }
}
