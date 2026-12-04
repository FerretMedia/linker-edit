import { expect, test, type Locator, type Page } from "@playwright/test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts gives the server <tmp>/linker-edit-e2e, signed in at a fake Linker whose orgs are the brands,
// and a stand-in GIMP whose GIMP files are JSON and whose renders are a 1×1 PNG.
const dir = path.join(os.tmpdir(), "linker-edit-e2e");
const brandTemplates = path.join(dir, "collections", "ferret-media", "templates");

/** A GIMP file of the stand-in's, saying whose it is in its title. */
function gimpFile(name: string, title: string): string {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-e2e-templates-"));
  const file = path.join(source, name);
  const layers = [{ name: "{title}", kind: "text", x: 60, y: 260, width: 600, height: 120, text: title }];
  fs.writeFileSync(file, JSON.stringify({ width: 1280, height: 720, layers }));
  return file;
}

async function openBrands(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Brands", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Brands" })).toBeVisible();
}

/** Drops files on an element as a file manager would. */
async function drop(page: Page, target: Locator, files: string[]) {
  const items = files.map((file) => ({ name: path.basename(file), text: fs.readFileSync(file, "utf8") }));
  const transfer = await page.evaluateHandle((items) => {
    const data = new DataTransfer();
    for (const { name, text } of items) data.items.add(new File([text], name));
    return data;
  }, items);
  await target.dispatchEvent("dragover", { dataTransfer: transfer });
  await target.dispatchEvent("drop", { dataTransfer: transfer });
}

test("templates are dropped or picked into Your own and a brand, start a graphic, and are edited and removed", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await openBrands(page);

  // Your own starts empty, and takes GIMP files dropped on it: copies, the dropped files stay.
  await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Your own" }).click();
  await expect(page.getByRole("heading", { name: "Your own", level: 1 })).toBeVisible();
  const own = page.getByRole("group", { name: "Templates" });
  await expect(own.getByText("Drop GIMP files (.xcf) here, or click to pick them")).toBeVisible();
  const card = gimpFile("Episode card.xcf", "YOUR OWN");
  const story = gimpFile("Episode story.xcf", "STORY");
  const notes = path.join(path.dirname(card), "notes.txt");
  fs.writeFileSync(notes, "not a template");
  const before = fs.readFileSync(card);
  await drop(page, own, [card, story, notes]);
  await expect(own.getByText("Added Episode card and Episode story. Left out 1 file that isn't a GIMP file.")).toBeVisible();
  await expect(own.getByRole("img", { name: "Preview of Episode card" })).toBeVisible();
  await expect(own.getByText("1280×720").first()).toBeVisible();
  expect(fs.readFileSync(card).equals(before)).toBe(true);
  expect(fs.readFileSync(path.join(dir, "templates", "Episode card.xcf")).equals(before)).toBe(true);

  // The brand's own, picked: one of the same name takes Your own's place in the brand.
  await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Ferret Media" }).click();
  const brand = page.getByRole("group", { name: "Templates" });
  await brand.locator('input[type="file"]').setInputFiles(gimpFile("Episode card.xcf", "FERRET MEDIA"));
  await expect(brand.getByRole("img", { name: "Preview of Episode card" })).toBeVisible();
  const template = path.join(brandTemplates, "Episode card.xcf");
  const brandBefore = fs.readFileSync(template);

  // Add project, Graphic, in the brand: its template and Your own's other one, one click away.
  await page.getByRole("button", { name: "Back" }).click();
  await openAddProject(page);
  await page.getByRole("radio", { name: "Graphic", exact: true }).click();
  await page.getByRole("combobox", { name: "Brand" }).selectOption({ label: "Ferret Media" });
  const templates = page.getByRole("radiogroup", { name: "Start from a template" });
  await expect(templates.getByRole("radio")).toHaveText(["Episode card", "Episode story"]);
  await templates.getByRole("radio", { name: "Episode card" }).click();
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("Episode card");
  await page.getByRole("textbox", { name: "Name" }).fill("Ep 7 card");
  await expect(page.getByText("A copy of Episode card goes in the project's graphics/ folder, and the template stays as it is.")).toBeVisible();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Threads" }).getByText("Ep 7 card").first()).toBeVisible();
  await expect(page.getByText("Episode card.xcf")).toBeVisible();
  // In the brand's folder in the projects folder.
  const copy = path.join(dir, "projects", "Ferret Media", "Ep 7 card", "graphics", "Episode card.xcf");
  expect(JSON.parse(fs.readFileSync(copy, "utf8")).layers[0].text).toBe("FERRET MEDIA");
  expect(fs.readFileSync(template).equals(brandBefore)).toBe(true);

  // Edit template opens the template itself as a project of its own.
  await openBrands(page);
  await page.getByRole("button", { name: "Edit the template Episode card" }).click();
  await expect(page.getByRole("navigation", { name: "Brands" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Threads" }).getByText("Episode card template").first()).toBeVisible();
  await expect(page.getByText("This is the template itself")).toBeVisible();
  await expect(page.getByText(template)).toBeVisible();

  // Remove takes a template out; the copy made from it stays.
  await openBrands(page);
  await page.getByRole("navigation", { name: "Brands" }).getByRole("button", { name: "Your own" }).click();
  // A file GIMP can't open says so where its preview would be, rather than that one is coming.
  const broken = path.join(path.dirname(card), "Broken.xcf");
  fs.writeFileSync(broken, "not a GIMP file");
  await drop(page, own, [broken]);
  await expect(own.getByText("Can't open it")).toBeVisible();
  await page.getByRole("button", { name: "Remove the template Broken" }).click();
  await page.getByRole("button", { name: "Remove the template Episode card" }).click();
  await page.getByRole("button", { name: "Remove the template Episode story" }).click();
  await expect(own.getByText("Drop GIMP files (.xcf) here, or click to pick them")).toBeVisible();
  expect(fs.readdirSync(path.join(dir, "templates")).filter((name) => name.endsWith(".xcf"))).toEqual([]);
  expect(fs.existsSync(copy)).toBe(true);
});
