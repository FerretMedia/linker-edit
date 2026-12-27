import { expect, test, type WebSocketRoute } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AppUpdate, ClientMessage, ServerMessage } from "../shared/protocol.ts";
import { fakeMachine, project, templateState, thread } from "./fake-machine.ts";
import { E2E_DIR } from "./place.ts";
import { fillFolder, openAddProject } from "./sidebar-helpers.ts";

// A project of this test's own, so the other specs running alongside don't touch its threads.
const dir = path.join(E2E_DIR, "team", "Sidebar");

test.beforeAll(() => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "linker-edit.json"), JSON.stringify({ version: 1, name: "Sidebar", resolve: null }));
});

test("a pinned thread is settled out of the inbox, found again, and the project scope and folders work", async ({ page }) => {
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("tab", { name: "Folder" }).click();
  const field = page.getByRole("combobox", { name: "Project folder" });
  await fillFolder(field, dir + path.sep);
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

test("a search with hundreds of matches reaches every one", async ({ page }, testInfo) => {
  const template = await templateState(String(testInfo.project.use.baseURL));
  const clips = Array.from({ length: 350 }, (_, index) => thread(`t${index}`, `Clip ${index}`));
  await fakeMachine(page, "/ws", template, "Studio-PC", [project("promo", "Spring promo", clips)]);
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Threads" });
  await expect(sidebar.getByTestId("sidebar-row-card").first()).toBeVisible();

  // Drawn as the list is scrolled; a screen reader still hears how many there are.
  const search = page.getByRole("combobox", { name: "Search threads" });
  const results = sidebar.getByRole("option");
  await search.fill("clip");
  await expect(results.first()).toHaveAttribute("aria-setsize", "350");
  expect(await results.count()).toBeLessThan(350);
  await expect(async () => {
    await results.last().scrollIntoViewIfNeeded();
    await expect(results).toHaveCount(350, { timeout: 100 });
  }).toPass();

  // Up from the first match goes to the last one, drawn or not. On a fresh page: a new search keeps the scroll place,
  // and draws up to it again.
  await page.reload();
  await search.fill("clip");
  await expect(results.first()).toHaveAttribute("aria-selected", "true");
  expect(await results.count()).toBeLessThan(350);
  await search.press("ArrowUp");
  await expect(search).toHaveAttribute("aria-activedescendant", "sidebar-thread-search-result-349");
  await expect(sidebar.locator("#sidebar-thread-search-result-349")).toBeInViewport();
});

test("a page reloaded as soon as its threads show lists them again before the computer answers", async ({ page }, testInfo) => {
  const template = await templateState(String(testInfo.project.use.baseURL));
  await fakeMachine(page, "/ws", template, "Studio-PC", [project("promo", "Spring promo", [thread("t1", "Cut the teaser")])]);
  await page.goto("/");
  const card = page.getByRole("navigation", { name: "Threads" }).getByTestId("sidebar-row-card").filter({ hasText: "Cut the teaser" });
  await expect(card).toBeVisible();
  await page.routeWebSocket((url) => url.pathname === "/ws", () => {});
  await page.reload();
  await expect(card).toBeVisible();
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
  // Ctrl+N picks the project from the sidebar's threads, so they must be in first.
  await expect(sidebar.getByRole("button", { name: /, workspace$/ }).first()).toBeVisible();

  // A new thread asks what to build in its project; "or start without a project" takes the unsent draft along.
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("heading", { name: /^What should we build in/ })).toBeVisible();
  await page.getByRole("textbox").fill("Plan a teaser");
  // AltGr is Ctrl+Alt on Windows: AltGr+N types ń on a Polish keyboard, and is no Ctrl+Alt+N.
  const typed = await page.getByRole("textbox").evaluate((box) =>
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "ń", code: "KeyN", ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true })),
  );
  expect(typed).toBe(true);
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

test("the update button at the foot of the sidebar checks, shows the download, and restarts or waits for Resolve", async ({ page }) => {
  const idle: AppUpdate = {
    status: "idle",
    channel: "stable",
    currentVersion: "2026.1101.900",
    availableVersion: null,
    downloadedVersion: null,
    percent: null,
    notes: [],
    checkedAt: null,
    error: null,
    downloadUrl: null,
    notApplied: null,
    waiting: false,
  };
  let appUpdate = idle;
  const asked: ClientMessage["type"][] = [];
  let toPage: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws/, (socket) => {
    toPage = socket;
    const server = socket.connectToServer();
    socket.onMessage((data) => {
      const message = JSON.parse(String(data)) as ClientMessage;
      if (message.type.endsWith("_app_update")) asked.push(message.type);
      else server.send(data);
    });
    server.onMessage((data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.type === "snapshot") message.state.appUpdate = appUpdate;
      if (message.type === "meta" || (message.type === "meta_patch" && "appUpdate" in message.meta)) message.meta.appUpdate = appUpdate;
      socket.send(JSON.stringify(message));
    });
  });
  const play = (next: Partial<AppUpdate>) => {
    appUpdate = { ...idle, ...next };
    toPage!.send(JSON.stringify({ type: "meta_patch", meta: { appUpdate } } satisfies ServerMessage));
  };

  await page.goto("/");
  const button = page.getByTestId("sidebar-update-button");
  await expect(page.getByTestId("sidebar").getByText("dev", { exact: true })).toBeVisible();
  await expect(page.getByTestId("sidebar").getByRole("button", { name: "dev" })).toHaveCount(0);

  await expect(button).toHaveAccessibleName("Check for updates");
  await button.click();
  await expect(button).toHaveAccessibleName("Checking for updates…");
  await page.mouse.move(600, 300);
  play({ status: "up-to-date" });
  await expect(page.getByRole("dialog", { name: "Linker-Edit is up to date" })).toContainText("2026.11.01 is the newest.");

  play({ status: "downloading", availableVersion: "2026.1205.1430", percent: 42 });
  await expect(button).toBeDisabled();
  await button.click({ force: true });

  const notes = ["Faster renders", "Undo for deletes"];
  play({ status: "downloaded", availableVersion: "2026.1205.1430", downloadedVersion: "2026.1205.1430", percent: 100, notes });
  await button.hover();
  const popover = page.getByRole("dialog", { name: "Update ready to install" });
  await expect(popover.getByRole("listitem")).toHaveText(notes);
  await button.click();

  play({ status: "downloaded", availableVersion: "2026.1205.1430", downloadedVersion: "2026.1205.1430", percent: 100, notes, waiting: true });
  await expect(page.getByRole("dialog", { name: "Updating when Resolve is free" })).toBeVisible();
  await button.click();

  await expect.poll(() => asked).toEqual(["check_app_update", "install_app_update", "cancel_app_update"]);
});
