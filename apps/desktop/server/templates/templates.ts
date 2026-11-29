// Templates: GIMP files a graphic starts from. Your own are in ~/LinkerEdit/templates, a brand's, sub-brand's or
// series' in its collections/<slug>/templates. A project gets them stacked like its skills: a template of the same
// name in a more specific folder wins. Files come in by being dropped or picked, and are always copied in.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { stackTemplates } from "../../shared/templates.ts";

/** A folder of templates, and whose they are. */
export interface TemplateRoot {
  /** The brand, sub-brand or series; null for Your own. */
  collectionId: string | null;
  /** As in 'Series "Podcast"'. */
  label: string;
  dir: string;
}

/** A template: a GIMP file in a templates folder, named after it. */
export interface Template {
  /** Its file name without .xcf. */
  name: string;
  file: string;
  root: TemplateRoot;
}

/** Big enough for a GIMP file full of photos; it keeps a mistaken drop from filling the disk. */
export const MAX_TEMPLATE_BYTES = 1024 ** 3;

const XCF = /\.xcf$/i;

/** The templates in one folder, by name. Files starting with a dot, such as an upload still coming in, aren't. */
export function templatesIn(root: TemplateRoot): Template[] {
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

/** A project's templates: every folder's, the most general first, where a later one of the same name wins. */
export const listTemplates = (roots: TemplateRoot[]): Template[] => stackTemplates(roots.map(templatesIn));

/** A template by name, in any case, with or without .xcf. */
export function findTemplate(templates: readonly Template[], name: string): Template | undefined {
  const wanted = name.trim().replace(XCF, "").toLowerCase();
  return templates.find((template) => template.name.toLowerCase() === wanted);
}

/**
 * The template a video's thumbnail starts from: one with "thumbnail" in its name, from the most specific folder that
 * has one (series, sub-brand, brand, then Your own), the first by name there. None without such a template.
 */
export function thumbnailTemplate(roots: readonly TemplateRoot[]): Template | undefined {
  for (const root of roots.toReversed()) {
    const found = templatesIn(root).find((template) => /thumbnail/i.test(template.name));
    if (found) return found;
  }
  return undefined;
}

/** The name a dropped or picked file has as a template, or why it can't be one. */
export function templateName(fileName: string): string | { refusal: string } {
  const base = path.basename(fileName.replaceAll("\\", "/"));
  if (!XCF.test(base)) return { refusal: `${base} isn't a GIMP file (.xcf).` };
  const name = base.slice(0, -".xcf".length).trim();
  if (!name || name.length > 120 || /[<>:"/\\|?*\u0000-\u001f]/.test(name) || name.startsWith(".") || name.endsWith(".")) {
    return { refusal: `"${base}" can't be a template's file name. Rename it, then add it again.` };
  }
  return name;
}

/** Fails the stream once more than max bytes went through. */
function capped(max: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      done(seen > max ? new Error(`A template can be up to ${Math.round(max / 1024 ** 2)} MB.`) : null, chunk);
    },
  });
}

/**
 * Copies a GIMP file into a templates folder as <name>.xcf, in place of one of the same name. It's written next to the
 * others under a hidden name first and renamed in, so a broken copy leaves the folder as it was.
 */
export async function addTemplate(dir: string, fileName: string, body: Readable, max = MAX_TEMPLATE_BYTES): Promise<{ name: string; replaced: boolean }> {
  const name = templateName(fileName);
  if (typeof name !== "string") throw new Error(name.refusal);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.xcf`);
  const temp = path.join(dir, `.${randomUUID()}.upload`);
  try {
    await pipeline(body, capped(max), fs.createWriteStream(temp));
    const replaced = fs.existsSync(file);
    fs.renameSync(temp, file);
    return { name, replaced };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Deletes a template's file and what Linker-Edit keeps next to it. */
export function removeTemplate(dir: string, name: string) {
  const plain = templateName(`${name}.xcf`);
  if (typeof plain !== "string") return;
  fs.rmSync(path.join(dir, `${plain}.xcf`), { force: true });
  for (const kept of templateCache({ name: plain, file: path.join(dir, `${plain}.xcf`) })) fs.rmSync(kept, { force: true });
}

/** Where a template's preview and what GIMP said about it are kept: in .previews/ next to it. */
export function templateCache(template: Pick<Template, "name" | "file">): [png: string, json: string] {
  const dir = path.join(path.dirname(template.file), ".previews");
  return [path.join(dir, `${template.name}.png`), path.join(dir, `${template.name}.json`)];
}
