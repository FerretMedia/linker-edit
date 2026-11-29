// A template's preview: a PNG GIMP renders at most PREVIEW_SIZE pixels wide and high, kept in .previews/ next to the
// template with its size and layers until the file changes. The Templates list shows it, and list_templates gives it
// to the agent.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { templateCache, type Template } from "./templates.ts";

export const PREVIEW_SIZE = 640;

/** A layer as bridge.py describes it: graphic_layers' shape. */
interface BridgeLayer {
  name: string;
  kind: "text" | "image" | "group";
  text?: string;
  font?: string;
  layers?: BridgeLayer[];
}

/** What bridge.py's preview op answers: the template's size and its layers, top first. */
export interface BridgePreview {
  width: number;
  height: number;
  layers: BridgeLayer[];
}

export type RenderPreview = (args: { file: string; out: string; size: number }) => Promise<BridgePreview>;

/** One of a template's layers, a group's own after it: the words to change, and slots like {photo} to fill. */
export interface TemplateLayer {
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
function versionOf(file: string): string | null {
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

/**
 * The previews the Templates lists show. Looking one up never waits for GIMP: a missing one is rendered behind it, one
 * template at a time, and changed() says when it's there or failed. A file GIMP couldn't render isn't tried again until
 * it changes.
 */
export function createTemplatePreviews(options: { render: RenderPreview; canRender: () => boolean; changed: () => void }) {
  const rendering = new Map<string, Promise<TemplateInfo>>();
  /** By template file: the version GIMP couldn't render, and what it said. */
  const failed = new Map<string, { version: string; error: string }>();

  function failure(template: Template): string | null {
    const known = failed.get(template.file);
    return known && known.version === versionOf(template.file) ? known.error : null;
  }

  function info(template: Template): Promise<TemplateInfo> {
    const cached = cachedInfo(template);
    if (cached) return Promise.resolve(cached);
    let job = rendering.get(template.file);
    if (!job) {
      job = renderInfo(template, options.render).finally(() => rendering.delete(template.file));
      rendering.set(template.file, job);
    }
    return job;
  }

  return {
    /** The preview, rendered first when it has to be. */
    info,
    /** The preview when there is one; else null, and GIMP renders it when it can. */
    peek(template: Template): TemplateInfo | null {
      const cached = cachedInfo(template);
      if (cached || rendering.has(template.file) || !options.canRender() || failure(template) !== null) return cached;
      info(template).then(options.changed, (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        failed.set(template.file, { version: versionOf(template.file) ?? "", error: message });
        console.error(`Couldn't render a preview of ${template.file}: ${message}`);
        options.changed();
      });
      return null;
    },
    /** What GIMP said when it couldn't render the template as it is now; null when it didn't fail. */
    failure,
  };
}

export type TemplatePreviews = ReturnType<typeof createTemplatePreviews>;
