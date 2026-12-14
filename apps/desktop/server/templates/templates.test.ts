import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { createCollections } from "../collections/collections.ts";
import { fileCollectionStore } from "../collections/store.ts";
import { findTemplate, templateCache } from "@linker-edit/gimp-mcp/templates.ts";
import { addTemplate, listTemplates, removeTemplate, thumbnailTemplate, type TemplateRoot } from "./templates.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-templates-"));
  dirs.push(dir);
  return dir;
}

/** A brand with a sub-brand and a series in it, kept on disk like the app keeps them, and Your own templates. */
function library() {
  const home = tempDir();
  const own = path.join(home, "templates");
  const collections = createCollections({
    store: fileCollectionStore({ root: home }),
    projectsDir: path.join(home, "projects"),
    skills: [],
    templates: own,
    projects: () => [],
    orgs: () => [{ id: "org_ferret", name: "Ferret Media", imageUrl: null }],
    setCollection: () => {},
    removeProject: () => {},
    changed: () => {},
  });
  collections.syncBrands();
  const id = (name: string) => collections.summaries().find((collection) => collection.name === name)!.id;
  collections.handle({ type: "create_collection", kind: "subbrand", name: "Shorts", parentId: id("Ferret Media") });
  collections.handle({ type: "create_collection", kind: "series", name: "Weekly", parentId: id("Shorts") });
  /** Puts a GIMP file in a templates folder, its text saying whose it is. */
  const put = (root: TemplateRoot | null, name: string) => {
    fs.mkdirSync(root!.dir, { recursive: true });
    fs.writeFileSync(path.join(root!.dir, `${name}.xcf`), `${root!.label}: ${name}`);
  };
  return { collections, id, put, own, home };
}

const whose = (file: string) => fs.readFileSync(file, "utf8");

describe("a project's templates", () => {
  it("stack Your own, the brand's, the sub-brand's and the series', and the later one of the same name wins", () => {
    const { collections, id, put, own, home } = library();
    const [brand, shorts, weekly] = [id("Ferret Media"), id("Shorts"), id("Weekly")];
    expect(collections.templateRoots(weekly).map((root) => [root.label, root.dir])).toEqual([
      ["Your own", own],
      ['Brand "Ferret Media"', path.join(home, "collections", "ferret-media", "templates")],
      ['Sub-brand "Shorts"', path.join(home, "collections", "shorts", "templates")],
      ['Series "Weekly"', path.join(home, "collections", "weekly", "templates")],
    ]);
    put(collections.templateRoot(null), "Thumbnail");
    put(collections.templateRoot(null), "Story");
    put(collections.templateRoot(brand), "Thumbnail");
    put(collections.templateRoot(brand), "Banner");
    put(collections.templateRoot(shorts), "banner");
    put(collections.templateRoot(weekly), "Thumbnail");

    const listed = (collectionId: string | null) => listTemplates(collections.templateRoots(collectionId)).map((template) => [template.name, whose(template.file)]);
    expect(listed(weekly)).toEqual([
      ["banner", 'Sub-brand "Shorts": banner'],
      ["Story", "Your own: Story"],
      ["Thumbnail", 'Series "Weekly": Thumbnail'],
    ]);
    expect(listed(shorts)).toEqual([
      ["banner", 'Sub-brand "Shorts": banner'],
      ["Story", "Your own: Story"],
      ["Thumbnail", 'Brand "Ferret Media": Thumbnail'],
    ]);
    expect(listed(null)).toEqual([
      ["Story", "Your own: Story"],
      ["Thumbnail", "Your own: Thumbnail"],
    ]);
    const templates = listTemplates(collections.templateRoots(weekly));
    expect(findTemplate(templates, "thumbnail.xcf")?.root.label).toBe('Series "Weekly"');
    expect(findTemplate(templates, "Logo")).toBeUndefined();
  });

  it("leave out what isn't a template: other files, hidden ones, and folders", () => {
    const { collections, put } = library();
    const root = collections.templateRoot(null)!;
    put(root, "Thumbnail");
    fs.writeFileSync(path.join(root.dir, "photo.png"), "");
    fs.writeFileSync(path.join(root.dir, ".a1b2.upload"), "");
    fs.writeFileSync(path.join(root.dir, ".hidden.xcf"), "");
    fs.mkdirSync(path.join(root.dir, "old.xcf"));
    expect(listTemplates([root]).map((template) => template.name)).toEqual(["Thumbnail"]);
  });

  it("give a video's thumbnail the one with thumbnail in its name from the most specific folder, or none", () => {
    const { collections, id, put } = library();
    const [brand, shorts, weekly] = [id("Ferret Media"), id("Shorts"), id("Weekly")];
    const picked = (collectionId: string | null) => {
      const template = thumbnailTemplate(collections.templateRoots(collectionId));
      return template && whose(template.file);
    };
    put(collections.templateRoot(null), "Story");
    expect(picked(weekly)).toBeUndefined();
    put(collections.templateRoot(null), "YouTube thumbnail");
    expect(picked(weekly)).toBe("Your own: YouTube thumbnail");
    put(collections.templateRoot(brand), "Thumbnail");
    put(collections.templateRoot(brand), "Banner");
    put(collections.templateRoot(weekly), "Banner");
    expect(picked(weekly)).toBe('Brand "Ferret Media": Thumbnail');
    put(collections.templateRoot(weekly), "Episode THUMBNAIL");
    put(collections.templateRoot(weekly), "Short thumbnail");
    expect(picked(weekly)).toBe('Series "Weekly": Episode THUMBNAIL');
    expect(picked(shorts)).toBe('Brand "Ferret Media": Thumbnail');
    expect(picked(null)).toBe("Your own: YouTube thumbnail");
  });
});

describe("adding a template", () => {
  it("copies the dropped file in and leaves the file where it was, as it was", async () => {
    const source = path.join(tempDir(), "Channel thumbnail.xcf");
    fs.writeFileSync(source, Buffer.from("gimp xcf v011\0layers", "latin1"));
    const before = fs.readFileSync(source);
    const dir = path.join(tempDir(), "templates");
    expect(await addTemplate(dir, "Channel thumbnail.xcf", fs.createReadStream(source))).toEqual({ name: "Channel thumbnail", replaced: false });
    expect(fs.readFileSync(path.join(dir, "Channel thumbnail.xcf")).equals(before)).toBe(true);
    expect(fs.readFileSync(source).equals(before)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(["Channel thumbnail.xcf"]);
  });

  it("replaces one of the same name, and refuses what isn't a GIMP file", async () => {
    const dir = tempDir();
    await addTemplate(dir, "Thumbnail.xcf", Readable.from([Buffer.from("first")]));
    expect(await addTemplate(dir, "folder/Thumbnail.xcf", Readable.from([Buffer.from("second")]))).toEqual({ name: "Thumbnail", replaced: true });
    expect(whose(path.join(dir, "Thumbnail.xcf"))).toBe("second");
    await expect(addTemplate(dir, "photo.png", Readable.from([Buffer.from("png")]))).rejects.toThrow("photo.png isn't a GIMP file (.xcf).");
    await expect(addTemplate(dir, "..xcf", Readable.from([Buffer.from("x")]))).rejects.toThrow("can't be a template's file name");
    expect(fs.readdirSync(dir)).toEqual(["Thumbnail.xcf"]);
  });

  it("leaves the folder as it was when the file is too big or the copy breaks off", async () => {
    const dir = tempDir();
    await addTemplate(dir, "Thumbnail.xcf", Readable.from([Buffer.from("kept")]));
    await expect(addTemplate(dir, "Thumbnail.xcf", Readable.from([Buffer.alloc(600), Buffer.alloc(600)]), 1000)).rejects.toThrow("A template can be up to");
    const broken = new Readable({
      read() {
        this.push(Buffer.from("half"));
        this.destroy(new Error("The connection closed."));
      },
    });
    await expect(addTemplate(dir, "Thumbnail.xcf", broken)).rejects.toThrow("The connection closed.");
    expect(fs.readdirSync(dir)).toEqual(["Thumbnail.xcf"]);
    expect(whose(path.join(dir, "Thumbnail.xcf"))).toBe("kept");
  });

  it("is undone by removing it, with its preview", async () => {
    const dir = tempDir();
    await addTemplate(dir, "Thumbnail.xcf", Readable.from([Buffer.from("x")]));
    const cache = templateCache({ name: "Thumbnail", file: path.join(dir, "Thumbnail.xcf") });
    fs.mkdirSync(path.dirname(cache[0]), { recursive: true });
    for (const file of cache) fs.writeFileSync(file, "");
    removeTemplate(dir, "Thumbnail");
    expect(fs.readdirSync(dir)).toEqual([".previews"]);
    expect(fs.readdirSync(path.join(dir, ".previews"))).toEqual([]);
    removeTemplate(dir, "../escape");
  });
});
