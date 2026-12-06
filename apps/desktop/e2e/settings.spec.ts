import { expect, test } from "@playwright/test";

test("settings pops out over the app, and closes with Escape, its X, or a click beside it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const open = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(settings).toBeVisible();
    await expect(page).toHaveURL(/#settings\/general$/);
  };

  await open();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await settings.getByRole("button", { name: "Remote access" }).click();
  await expect(settings.getByRole("heading", { name: "Remote access", level: 1 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(page).not.toHaveURL(/#settings/);

  await open();
  await settings.getByRole("button", { name: "Close" }).click();
  await expect(settings).toHaveCount(0);

  await open();
  const heading = (await settings.getByRole("heading", { name: "General", level: 1 }).boundingBox())!;
  await page.mouse.move(heading.x + 4, heading.y + heading.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, 400, { steps: 4 });
  await page.mouse.up();
  await expect(settings).toBeVisible();
  await page.mouse.click(10, 400);
  await expect(settings).toHaveCount(0);
});

test("Escape closes a menu inside settings before settings", async ({ page }) => {
  await page.goto("/#settings/skills");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const card = settings.getByRole("region", { name: "Skills" });
  await card.getByRole("button", { name: "Import" }).click();
  await expect(card.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByRole("menu")).toHaveCount(0);
  await expect(settings).toBeVisible();

  await card.getByRole("button", { name: "Import" }).click();
  await card.getByRole("menuitem", { name: "From Git…" }).click();
  await card.getByLabel("Link to a Git repository").press("Escape");
  await expect(card.getByLabel("Link to a Git repository")).toHaveCount(0);
  await expect(settings).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
});

for (const { width, height } of [
  { width: 1100, height: 800 },
  { width: 1100, height: 400 },
  { width: 390, height: 844 },
]) {
  test(`settings fit their card, with nothing cut off or scrolling sideways, at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#settings/general");
    const settings = page.getByRole("dialog", { name: "Settings" });
    const nav = settings.getByRole("navigation", { name: "Settings" });
    await expect(nav).toBeVisible();
    const names = (await nav.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!))).filter(
      (name) => name !== "Library",
    );
    expect(names).toContain("Agents");
    for (const name of names) {
      await nav.getByRole("button", { name, exact: true }).click();
      await expect(settings.getByRole("heading", { name, level: 1 })).toBeVisible();
      const card = (await settings.locator(":scope > div").boundingBox())!;
      expect(card.x, name).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width, name).toBeLessThanOrEqual(width);
      const spilling = await settings.evaluate((dialog) =>
        [...dialog.querySelectorAll("*")]
          .filter((at) => {
            if (at.parentElement === dialog) return at.scrollWidth > at.clientWidth || at.scrollHeight > at.clientHeight;
            const overflow = getComputedStyle(at).overflowX;
            return (overflow === "auto" || overflow === "scroll") && at.scrollWidth > at.clientWidth;
          })
          .map((at) => at.className),
      );
      expect(spilling, name).toEqual([]);
    }
  });
}

test("a theme paints both modes, stays after a reload, and T3 Code's own look comes back", async ({ page }) => {
  await page.goto("/#settings/general");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const mode = (name: string) => settings.getByRole("radiogroup", { name: "Mode" }).getByRole("radio", { name }).click();
  const theme = (name: string) => settings.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name, exact: true });
  const background = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--background").trim());

  await mode("Light");
  const t3CodeLight = await background();
  await theme("Grove").click();
  await expect(theme("Grove")).toBeChecked();
  await expect.poll(background).toBe("oklch(0.972369 0.005497 157.15)");
  await mode("Dark");
  await expect.poll(background).toBe("oklch(0.260865 0.02152 162.75)");

  await page.reload();
  await expect(theme("Grove")).toBeChecked();
  await expect.poll(background).toBe("oklch(0.260865 0.02152 162.75)");

  await mode("Light");
  await theme("T3 Code").click();
  await expect(theme("T3 Code")).toBeChecked();
  await expect.poll(background).toBe(t3CodeLight);
});
