import { expect, test } from "@playwright/test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { openAddProject } from "./sidebar-helpers.ts";

// A project of this test's own, so the other specs running alongside don't touch its threads.
const dir = path.join(os.tmpdir(), "linker-edit-e2e", "team", "Sidebar");

test.beforeAll(() => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "linker-edit.json"), JSON.stringify({ version: 1, name: "Sidebar", resolve: null }));
});

test("a pinned thread is settled out of the inbox, found again, and the project scope and folders work", async ({ page }) => {
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("tab", { name: "Folder" }).click();
  const field = page.getByRole("combobox", { name: "Project folder" });
  await field.fill(dir + path.sep);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The new project's thread: a card in the inbox that names its project, renamed so it can be found.
  const sidebar = page.getByRole("navigation", { name: "Threads" });
  const open = sidebar.getByTestId("sidebar-row-card").and(page.locator("[aria-current=page]"));
  await expect(open).toContainText("Sidebar");
  await open.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename thread" }).click();
  await page.getByRole("textbox", { name: "Thread title" }).fill("Trailer for the launch");
  await page.keyboard.press("Enter");
  const card = sidebar.getByTestId("sidebar-row-card").filter({ hasText: "Trailer for the launch" });
  await expect(card).toBeVisible();

  // Pinned: it stays a card, with its pin.
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin thread" }).click();
  await expect(card.getByRole("button", { name: "Unpin thread" })).toBeVisible();

  // The Projects menu lists only this project's threads, and All projects lists every one again.
  await page.getByRole("button", { name: "Projects" }).click();
  await page.getByRole("option", { name: /^Sidebar/ }).click();
  await expect(page.getByRole("button", { name: "Projects: Sidebar" })).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-row-card")).toHaveCount(1);
  await page.getByRole("button", { name: "Projects: Sidebar" }).click();
  await page.getByRole("option", { name: "All projects" }).click();
  await expect(page.getByRole("button", { name: "Projects", exact: true })).toBeVisible();

  // Settled from its hover action: the open thread moves on, and it's off the list, counted on the closed shelf.
  await card.hover();
  await card.getByRole("button", { name: "Settle thread" }).click();
  await expect(sidebar.getByText("Trailer for the launch")).toHaveCount(0);
  await expect(sidebar.getByTestId("sidebar-settled-shelf-toggle")).toBeVisible();

  // Search finds it, and opens it; open, it shows on the closed shelf.
  await page.getByRole("combobox", { name: "Search threads" }).fill("trailer launch");
  await expect(sidebar.getByRole("option", { name: /Trailer for the launch/ })).toBeVisible();
  await page.getByRole("combobox", { name: "Search threads" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trailer for the launch");
  const slim = sidebar.getByTestId("sidebar-row-slim").filter({ hasText: "Trailer for the launch" });
  await expect(slim).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-settled-shelf-toggle")).toHaveAttribute("aria-expanded", "false");

  // Un-settled from its hover action, it's back in the inbox.
  await slim.hover();
  await slim.getByRole("button", { name: "Un-settle thread" }).click();
  await expect(card).toBeVisible();

  // Project folders, T3 Code's other layout, are a setting of this window.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Group threads into project folders" }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close" }).click();
  await expect(sidebar.getByTestId("sidebar-project-folder").filter({ hasText: "Sidebar" })).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-row-folder").filter({ hasText: "Trailer for the launch" })).toBeVisible();
});

test("the sidebar is resized by dragging its edge, and keeps its width after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const sidebar = page.getByTestId("sidebar");
  const rail = page.getByRole("separator", { name: "Resize sidebar" });
  await expect(sidebar).toHaveCSS("width", "256px");

  const box = (await rail.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + 300;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 4 });
  await page.mouse.move(x + 100, y, { steps: 4 });
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "356px");

  await page.reload();
  await expect(sidebar).toHaveCSS("width", "356px");

  // A narrow window shows it narrower, leaving the chat 640px, and a click on the edge there forgets nothing.
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(sidebar).toHaveCSS("width", "208px");
  await rail.click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(sidebar).toHaveCSS("width", "356px");

  // A double-click goes back to 256px.
  await rail.dblclick();
  await expect(sidebar).toHaveCSS("width", "256px");
});

test("a new thread starts without a project, like T3 Code, takes its draft along, shows as No project, and moves back to a project", async ({ page }) => {
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Threads" });

  // A new thread asks what to build in its project; "or start without a project" takes the unsent draft along.
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("heading", { name: /^What should we build in/ })).toBeVisible();
  await page.getByRole("textbox").fill("Plan a teaser");
  await page.getByRole("button", { name: "or start without a project" }).click();
  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("Plan a teaser");
  await expect(page.getByText(/^Working folder:/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Toggle right panel" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Thumbnail", exact: true })).toHaveCount(0);

  // In the inbox shelves it reads No project and has no project settings.
  const open = sidebar.getByTestId("sidebar-row-card").and(page.locator("[aria-current=page]"));
  await expect(open).toContainText("No project");
  await open.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Project settings" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Rename thread" }).click();
  await page.getByRole("textbox", { name: "Thread title" }).fill("Launch script ideas");
  await page.keyboard.press("Enter");
  await expect(sidebar.getByTestId("sidebar-row-card").filter({ hasText: "Launch script ideas" })).toBeVisible();

  // In folders view it sits under No project, whose menu starts another and has no project settings.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Group threads into project folders" }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close" }).click();
  const folder = sidebar.getByTestId("sidebar-project-folder").filter({ hasText: "No project" });
  await expect(folder).toBeVisible();
  await expect(sidebar.getByTestId("sidebar-row-folder").filter({ hasText: "Launch script ideas" })).toBeVisible();
  await folder.getByRole("button", { name: /^No project/ }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "New thread" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Project settings" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Archive project" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Ctrl+Alt+N starts one too, and its No project picker moves the draft to a project.
  await page.keyboard.press("ControlOrMeta+Alt+n");
  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await page.getByRole("textbox").fill("Cut the intro");
  await page.getByRole("button", { name: "Project: No project" }).click();
  await page.getByRole("listbox", { name: "Projects" }).getByRole("option").first().click();
  await expect(page.getByRole("heading", { name: /^What should we build in/ })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveValue("Cut the intro");
});
