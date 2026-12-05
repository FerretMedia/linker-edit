import { expect, test } from "@playwright/test";
import { fakeMachine, project, templateState, thread } from "./fake-machine.ts";

test("after switching projects the preview shows the new project's timeline or why it can't, never the last one's", async ({ page, baseURL }) => {
  await fakeMachine(page, "/ws", await templateState(String(baseURL)), "Studio-PC", [
    project("launch", "Launch", [thread("t1", "Cut the teaser")]),
    project("promo", "Promo", [thread("t2", "Captions")]),
  ]);
  // Resolve has Launch open: its timeline plays, and Promo's is refused, as the server answers.
  await page.route(
    (url) => url.pathname === "/api/timeline",
    (route) =>
      new URL(route.request().url()).searchParams.get("project") === "launch"
        ? route.fulfill({ json: { id: "tl1", name: "Launch edit", commit: null, fps: 25, width: 1920, height: 1080, duration: 12, video: [], audio: [], markers: [] } })
        : route.fulfill({ status: 500, json: { error: 'Resolve has "Launch" open, not this project\'s "Promo". Open "Promo" in Resolve to continue.' } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const preview = page.getByRole("complementary").filter({ has: page.getByRole("heading", { name: "Preview", exact: true }) });
  await expect(preview.getByText("Launch edit", { exact: true })).toBeVisible();

  await page.getByTestId("sidebar-row-card").filter({ hasText: "Captions" }).click();
  await expect(preview.getByText('Resolve has "Launch" open, not this project\'s "Promo".', { exact: false })).toBeVisible();
  await expect(preview.getByText("Launch edit", { exact: true })).toHaveCount(0);
});

test("a reload that fails shows why instead of the timeline it could not refresh", async ({ page, baseURL }) => {
  await fakeMachine(page, "/ws", await templateState(String(baseURL)), "Studio-PC", [project("launch", "Launch", [thread("t1", "Cut the teaser")])]);
  let resolveOpen = true;
  await page.route(
    (url) => url.pathname === "/api/timeline",
    (route) =>
      resolveOpen
        ? route.fulfill({ json: { id: "tl1", name: "Launch edit", commit: null, fps: 25, width: 1920, height: 1080, duration: 12, video: [], audio: [], markers: [] } })
        : route.fulfill({ status: 500, json: { error: "Resolve is not running." } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const preview = page.getByRole("complementary").filter({ has: page.getByRole("heading", { name: "Preview", exact: true }) });
  await expect(preview.getByText("Launch edit", { exact: true })).toBeVisible();

  resolveOpen = false;
  await preview.getByRole("button", { name: "reload", exact: true }).click();
  await expect(preview.getByText("Resolve is not running.")).toBeVisible();
  await expect(preview.getByText("Launch edit", { exact: true })).toHaveCount(0);
});
