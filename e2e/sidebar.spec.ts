import { expect, test } from "@playwright/test";

test("the sidebar is resized by dragging its edge, and keeps its width after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const sidebar = page.locator("aside");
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

  // Never narrower than 208px, never leaving the chat less than 640px.
  await page.mouse.move(x + 100, y);
  await page.mouse.down();
  await page.mouse.move(0, y, { steps: 4 });
  await page.mouse.up();
  await expect(sidebar).toHaveCSS("width", "208px");
  await page.setViewportSize({ width: 900, height: 800 });
  await rail.dblclick();
  await expect(sidebar).toHaveCSS("width", "256px");
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(sidebar).toHaveCSS("width", "208px");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(sidebar).toHaveCSS("width", "256px");
});
