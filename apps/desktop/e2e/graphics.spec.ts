import { expect, test } from "@playwright/test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts gives the server a stand-in GIMP that logs each call here, and a recorded graphic turn.
const gimpLog = path.join(os.tmpdir(), "linker-edit-e2e", "fake-gimp.jsonl");

const calls = () =>
  fs.existsSync(gimpLog)
    ? fs
        .readFileSync(gimpLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { op: string; at: number })
    : [];

test("a graphic project shows each render as the agent makes it, and GIMP's state in the footer", async ({ page }) => {
  // chat.spec.ts may switch the server to Supervised meanwhile: then each graphic change asks first.
  await page.addLocatorHandler(page.getByText(/^Allow GIMP:/), () => page.getByRole("button", { name: "Allow", exact: true }).click());
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("radio", { name: "Graphic in GIMP" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Thumbnail");
  await page.getByRole("radio", { name: /YouTube thumbnail/ }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();

  const sidebar = page.getByRole("navigation", { name: "Threads" });
  await expect(sidebar.getByText("Thumbnail").first()).toBeVisible();
  // Its graphic panel opens with it, before anything is rendered.
  await expect(page.getByText("Thumbnail.xcf")).toBeVisible();
  await expect(page.getByText("No render yet.")).toBeVisible();
  // The footer says how GIMP is, and nothing about Resolve.
  const footer = page.getByRole("button", { name: /GIMP stand-in/ });
  await expect(footer).toContainText("Graphic tools ready");
  await expect(page.getByRole("button", { name: /Resolve/ })).toHaveCount(0);

  // When the render shows, by the page's clock, which is the computer's like the stand-in's.
  await page.evaluate(() => {
    document.addEventListener(
      "load",
      (event) => {
        const image = event.target;
        if (image instanceof HTMLImageElement && image.alt.startsWith("Latest render")) (window as { shownAt?: number }).shownAt ??= Date.now();
      },
      true,
    );
  });
  await page.getByRole("textbox").last().fill("Make a YouTube thumbnail that says I TRIED A GIMP MCP");
  await page.getByRole("button", { name: "Send" }).click();
  const render = page.getByRole("img", { name: "Latest render of Thumbnail" });
  await expect(render).toBeVisible();
  await expect(render).toHaveJSProperty("complete", true);
  await expect(page.getByText("The title reads at thumbnail size.")).toBeVisible();

  const ops = calls().map((call) => call.op);
  expect(ops.indexOf("graphic_new")).toBeLessThan(ops.indexOf("add_layer"));
  expect(ops.indexOf("add_layer")).toBeLessThan(ops.indexOf("render"));
  const shown = (await page.evaluate(() => (window as { shownAt?: number }).shownAt))!;
  // The bridge answers a render as soon as it has it: from there to the panel showing it.
  const rendered = calls().findLast((call) => call.op === "render" && call.at <= shown)!.at;
  console.log(`Render to panel: ${shown - rendered} ms`);
  expect(shown - rendered).toBeLessThan(1000);

  // A video project's footer isn't GIMP's.
  await sidebar.getByText("workspace").first().click();
  await expect(footer).toHaveCount(0);
});
