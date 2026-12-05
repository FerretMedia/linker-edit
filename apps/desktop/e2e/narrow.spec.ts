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

test("in a small window a side panel opens over the chat, which keeps its width", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("sidebar")).toBeVisible();
  const composer = page.getByRole("textbox");
  const { width } = (await composer.boundingBox())!;

  await page.getByRole("button", { name: "Project file" }).click();
  const sheet = page.getByRole("dialog", { name: "Project file" });
  await expect(sheet).toBeVisible();
  expect((await composer.boundingBox())!.width).toBe(width);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});
