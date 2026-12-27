import { expect, test, type Page } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";
import { E2E_DRIVE_PROJECT, E2E_DRIVE_TREE, FAKE_GOOGLE_USER } from "./fake-google.ts";
import { E2E_DIR } from "./place.ts";
import { openAddProject } from "./sidebar-helpers.ts";

// playwright.config.ts puts a project folder that mirrors one on the fake Google's Drive at this path.
const reel = path.join(E2E_DIR, "team", "Launch reel");

const driveSettings = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Google Drive" }) });

// A test that stops halfway leaves Google signed in: the next one starts signed out all the same.
test.afterEach(async ({ page }) => {
  await page.goto("/#settings/account");
  const signOut = driveSettings(page).getByRole("button", { name: "Sign out" });
  await expect(signOut.or(driveSettings(page).getByRole("link", { name: "Sign in" }))).toBeVisible();
  if (await signOut.isVisible()) await signOut.click();
});

async function signIn(page: Page) {
  await page.goto("/#settings/account");
  const tab = page.context().waitForEvent("page");
  await driveSettings(page).getByRole("link", { name: "Sign in" }).click();
  await expect((await tab).getByRole("heading", { name: "Signed in to Google Drive" })).toBeVisible();
  await expect(driveSettings(page).getByText(FAKE_GOOGLE_USER.emailAddress)).toBeVisible();
}

// Against the fake Google: Sign in opens Google's consent screen in a tab, which comes back to Linker-Edit's own
// listener on 127.0.0.1, and the settings show the account.
test("signs in to Google Drive in the browser, and out again", async ({ page }) => {
  await signIn(page);
  await driveSettings(page).getByRole("button", { name: "Sign out" }).click();
  await expect(driveSettings(page).getByRole("link", { name: "Sign in" })).toBeVisible();
});

test("a project on Google Drive syncs while signed in, and says why it stopped once signed out", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("tab", { name: "Folder" }).click();
  const field = page.getByRole("combobox", { name: "Project folder" });
  // Home fills in the empty field by itself; arriving halfway through fill(), it would end up in front of this path.
  await expect(field).not.toHaveValue("");
  await field.fill(reel + path.sep);
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
  await field.press("Enter");

  // In the Projects menu, where the inbox lists projects.
  await page.getByRole("button", { name: /^Projects/ }).click();
  const sync = page.getByTestId("sidebar-scope-project").filter({ hasText: "Launch reel" }).getByTestId("sidebar-project-sync");
  // The fake Drive sends the clip slowly enough to see it come down.
  await expect(sync).toContainText(/Syncing with Google Drive, \d+%/);
  await expect(sync).toContainText("Up to date on Google Drive");
  expect(fs.statSync(path.join(reel, E2E_DRIVE_PROJECT.clip)).size).toBe(E2E_DRIVE_PROJECT.clipSize);

  await page.goto("/#settings/account");
  await driveSettings(page).getByRole("button", { name: "Sign out" }).click();
  await page.goto("/");
  await page.getByRole("button", { name: /^Projects/ }).click();
  await expect(sync).toContainText("Sign in to Google Drive in Settings to sync this project.");
});

const projectsDir = path.join(E2E_DIR, "projects");

// fake-google.ts seeds Linker-Edit/Drive Studio/Weekly/Week 1 on the fake Drive, as another computer left it.
test("a project only on Google Drive shows greyed in the sidebar, and a copy here lands in its brand and series with their rules", async ({ page }) => {
  const { brand, series, project } = E2E_DRIVE_TREE;
  await signIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^Projects/ }).click();
  const cloud = page.getByTestId("sidebar-scope-cloud").filter({ hasText: project.name });
  await expect(cloud).toHaveAttribute("aria-label", `${project.name}, on Google Drive only`);
  await cloud.click();

  // Add project opens on Google Drive with it picked, to keep a copy in the projects folder.
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("tab", { name: "Google Drive" })).toHaveAttribute("aria-selected", "true");
  const listed = dialog.getByRole("radio", { name: new RegExp(project.name) });
  await expect(listed).toHaveAttribute("aria-checked", "true");
  await expect(listed).toContainText(`${brand.name} / ${series.name}`);
  await dialog.getByRole("button", { name: "Mirror here" }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: /^Projects/ }).click();
  const sync = page.getByTestId("sidebar-scope-project").filter({ hasText: project.name }).getByTestId("sidebar-project-sync");
  // A pass that meets a file changing under it, such as AGENTS.md, leaves it for the next one, 5 seconds on.
  await expect(sync).toContainText("Up to date on Google Drive", { timeout: 15_000 });
  const copy = path.join(projectsDir, project.name);
  expect(fs.statSync(path.join(copy, "clip.mov")).size).toBe(64 * 1024);
  // Its agent reads the rules of the brand and the series, which came from Drive with them.
  const agents = fs.readFileSync(path.join(copy, "AGENTS.md"), "utf8");
  expect(agents).toContain(brand.rules);
  expect(agents).toContain(series.rules);
});

test("Move to Drive puts a project on Google Drive in its brand's and series' folders", async ({ page }) => {
  const { brand, series } = E2E_DRIVE_TREE;
  const dir = path.join(E2E_DIR, "team", "Drive promo");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "linker-edit.json"), JSON.stringify({ version: 1, name: "Drive promo", resolve: null, collection: { id: series.id, name: series.name } }));
  await signIn(page);
  await page.goto("/");
  await openAddProject(page);
  await page.getByRole("tab", { name: "Folder" }).click();
  const field = page.getByRole("combobox", { name: "Project folder" });
  await expect(field).not.toHaveValue("");
  await field.fill(dir + path.sep);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: /^Projects/ }).click();
  const row = page.getByTestId("sidebar-scope-project").filter({ hasText: "Drive promo" });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to Drive" }).click();
  await page.getByRole("button", { name: /^Projects/ }).click();
  await expect(row.getByTestId("sidebar-project-sync")).toContainText("Up to date on Google Drive", { timeout: 15_000 });
  await page.keyboard.press("Escape");

  // Drive has it in the folders of its brand and series, as this computer's.
  await openAddProject(page);
  await page.getByRole("tab", { name: "Google Drive" }).click();
  const listed = page.getByRole("dialog").getByRole("radio", { name: /Drive promo/ });
  await expect(listed).toContainText(`${brand.name} / ${series.name}`);
  await expect(listed).toBeDisabled();
});
