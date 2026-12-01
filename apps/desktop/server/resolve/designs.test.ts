import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { changeDesign, designName, findDesign, fusionTitlesDir, MOTIONS, saveDesign, savedDesigns, STOCK } from "./designs.ts";

describe("designs", () => {
  it("takes changes to any field, and motions by name or effect by effect", () => {
    const design = changeDesign(STOCK.lower_third, "Northwind", {
      font: "Poppins",
      color: "#ff0000cc",
      accent: "none",
      enter: { motion: "fade", seconds: 0.8 },
      exit: { slide: { from: "right", distance: 0.1 }, scale: 1, easing: "overshoot" },
    });
    expect(design).toMatchObject({ kind: "title", name: "Northwind", font: "Poppins", color: "#FF0000CC", accent: null, align: "left" });
    expect(design.enter).toEqual({ ...MOTIONS.fade.enter, seconds: 0.8 });
    // The rest of the way out is lower_third's own: it still drops away behind its edge, now to the right.
    expect(design.exit).toEqual({ ...STOCK.lower_third.exit, slide: { from: "right", distance: 0.1 }, scale: 1, easing: "overshoot" });
    expect(changeDesign(design, "Northwind", { enter: { slide: { from: "above", edge: true } } }).enter.slide).toEqual({ from: "above", edge: true });
    expect(changeDesign(design, "Northwind", { exit: { slide: { from: "none" } } }).exit.slide).toBeNull();
  });

  it("says every wrong field at once, and which fields there are", () => {
    expect(() => changeDesign(STOCK.title, "X", { align: "right", subtitle_size: 1, accent: "blue", words: 3 })).toThrow(
      "align is one of left, center. subtitle_size is a number from 0.02 to 0.25. accent is a color like \"#FFD400\". words isn't a design field; they are font, bold, size, uppercase, color, outline, outline_color, shadow, box, position, align, accent, subtitle_font, subtitle_size, subtitle_color, enter, exit.",
    );
    expect(() => changeDesign(STOCK.title, "X", { enter: { motion: "spin", bounce: true } })).toThrow("enter motion is one of slide, fade, typewriter, pop, none.");
    expect(() => changeDesign(STOCK.title, "X", { enter: { bounce: true, seconds: 9 } })).toThrow(/^enter bounce isn't a field of enter; .*\. seconds is a number from 0 to 3\.$/);
    expect(() => changeDesign(STOCK.title, "X", { enter: "slide" })).toThrow(/^enter is an object/);
    for (const slide of [{ from: "below" }, { from: "below", edge: true, distance: 0.2 }, { from: "sideways", edge: true }, { from: "below", distance: 2 }]) {
      expect(() => changeDesign(STOCK.title, "X", { exit: { slide } }), JSON.stringify(slide)).toThrow(/^exit slide is \{"from"/);
    }
  });

  it("names a design as Resolve's Effects library can show it", () => {
    expect(designName("  Northwind lower third ")).toBe("Northwind lower third");
    for (const bad of ["", "a/b", "C:x", ".hidden", "x".repeat(61), 7]) expect(() => designName(bad), String(bad)).toThrow(/^name is up to 60 characters/);
  });
});

describe("saved designs", () => {
  const titles = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-designs-")), "Titles");

  it("keeps a design and its .setting in Resolve's titles under Linker AI, found again by name in any case", () => {
    const dir = titles();
    const design = changeDesign(STOCK.title, "Northwind Card", { color: "#123456" });
    const files = saveDesign(dir, design, "{ setting }");
    expect(files).toEqual({ json: path.join(dir, "Linker AI", "Northwind Card.json"), setting: path.join(dir, "Linker AI", "Northwind Card.setting") });
    expect(fs.readFileSync(files.setting, "utf8")).toBe("{ setting }");
    expect(findDesign(dir, "northwind card")).toEqual(design);
    expect(findDesign(dir, "LOWER_THIRD")).toEqual(STOCK.lower_third);
  });

  it("replaces a design saved under the same name in another case, and leaves out files that aren't designs", () => {
    const dir = titles();
    saveDesign(dir, changeDesign(STOCK.title, "Northwind Card", {}), "old");
    saveDesign(dir, changeDesign(STOCK.title, "northwind card", { size: 0.1 }), "new");
    fs.writeFileSync(path.join(dir, "Linker AI", "Broken.json"), "{");
    fs.writeFileSync(path.join(dir, "Linker AI", "Wrong.json"), JSON.stringify({ kind: "title", name: "Wrong", size: 9 }));
    expect(fs.readdirSync(path.join(dir, "Linker AI")).sort()).toEqual(["Broken.json", "Wrong.json", "northwind card.json", "northwind card.setting"]);
    expect(savedDesigns(dir).map((design) => [design.name, design.size])).toEqual([["northwind card", 0.1]]);
    expect(() => findDesign(dir, "Wrong")).toThrow('There is no design "Wrong". The designs are lower_third, title, northwind card.');
  });

  it("finds Resolve's titles folder on each system", () => {
    expect(fusionTitlesDir("win32", { APPDATA: "C:\\Users\\Ann\\AppData\\Roaming" }, "C:\\Users\\Ann")).toBe(
      "C:\\Users\\Ann\\AppData\\Roaming\\Blackmagic Design\\DaVinci Resolve\\Support\\Fusion\\Templates\\Edit\\Titles",
    );
    expect(fusionTitlesDir("darwin", {}, "/Users/ann")).toBe("/Users/ann/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles");
    expect(fusionTitlesDir("linux", {}, "/home/ann")).toBe("/home/ann/.local/share/DaVinciResolve/Fusion/Templates/Edit/Titles");
  });
});
