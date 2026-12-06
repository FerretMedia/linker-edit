import { expect, test } from "@playwright/test";
import type { AppState } from "../shared/protocol.ts";
import { fakeMachine, project, templateState, thread } from "./fake-machine.ts";

// On a phone or in a small window the chat keeps its width, and the sidebar and side panels open over it, as in T3 Code.
let template: AppState;

test.beforeAll(async ({}, testInfo) => {
  template = await templateState(String(testInfo.project.use.baseURL));
});

test.beforeEach(async ({ page }) => {
  await fakeMachine(page, "/ws", template, "Studio-PC", [project("promo", "Spring promo", [thread("t1", "Cut the teaser"), thread("t2", "Captions")])]);
});

test("on a phone the chat has the screen, and the sidebar opens over it until a thread is picked", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const sidebar = page.getByTestId("sidebar");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Cut the teaser");
  await expect(sidebar).toBeHidden();

  const toggle = page.getByRole("button", { name: "Toggle sidebar" });
  await toggle.click();
  await expect(sidebar).toBeVisible();
  await expect(page.getByRole("separator", { name: "Resize sidebar" })).toHaveCount(0);

  // Escape closes only what is on top: a thread's menu, or the account menu, and the sidebar stays.
  const menu = page.getByRole("menu");
  await sidebar.getByTestId("sidebar-row-card").filter({ hasText: "Captions" }).click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await sidebar.getByText("Jane Doe").hover();
  await sidebar.getByRole("button", { name: "Linker account" }).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Escape");
  await expect(sidebar).toBeHidden();

  await toggle.click();
  await sidebar.getByTestId("sidebar-row-card").filter({ hasText: "Captions" }).click();
  await expect(heading).toHaveText("Captions");
  await expect(sidebar).toBeHidden();
});

test("in a small window a side panel opens over the chat, which keeps its width", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("sidebar")).toBeVisible();
  const composer = page.getByRole("main").getByRole("textbox");
  const { width } = (await composer.boundingBox())!;

  const panelToggle = page.getByRole("button", { name: "Toggle right panel" });
  await panelToggle.click();
  const sheet = page.getByRole("dialog", { name: "Right panel" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("tab", { name: "Project file" }).click();
  await expect(sheet.getByRole("tab", { name: "Project file" })).toHaveAttribute("aria-selected", "true");
  expect((await composer.boundingBox())!.width).toBe(width);

  // Escape closes it even from the project file, which keeps what was typed and not saved yet.
  const notes = sheet.getByRole("textbox", { name: "Project file" });
  await notes.fill("# Spring promo\n\nA teaser for the spring sale.");
  await notes.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.locator("textarea[aria-label='Project file']")).toHaveCount(0);
  await panelToggle.click();
  await expect(notes).toHaveValue("# Spring promo\n\nA teaser for the spring sale.");
  await expect(sheet.getByRole("button", { name: "Save" })).toBeEnabled();
});
