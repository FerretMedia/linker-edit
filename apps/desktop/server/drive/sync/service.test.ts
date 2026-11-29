import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fakeGoogle } from "../../../e2e/fake-google.ts";
import { createDriveClient } from "../client.ts";
import { createDriveSync } from "./service.ts";

let google: ReturnType<typeof fakeGoogle>;
let url: string;

beforeEach(async () => {
  google = fakeGoogle();
  await new Promise<void>((resolve) => google.server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(google.server.address() as AddressInfo).port}`;
});
afterEach(() => void google.server.close());

function service(account: string | null) {
  const drive = createDriveClient({ token: async () => "fake-access-test", url, sleep: async () => {} });
  return createDriveSync({ drive, accountId: () => account, computer: "rig", every: 60_000, log: () => {} });
}

it("syncs now for whoever asks, with a pass that starts after they asked, and says what Drive has after it", async () => {
  const folderId = google.drive.add({ name: "Launch reel", parent: "root" }).id;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-sync-now-"));
  const sync = service("a1");
  // The file appears once the pass start() began has looked: only a pass after it can have it.
  let passes = 0;
  sync.onPass(() => void (++passes === 1 && fs.writeFileSync(path.join(dir, "cut.drp"), "drp")));
  sync.start("p1", dir, { folderId, accountId: "a1" });
  const result = await sync.syncNow("p1");
  expect(passes).toBe(2);
  expect(result.remote.files["cut.drp"]).toMatchObject({ md5: expect.any(String), size: 3 });
  expect(result.failures).toEqual([]);
  sync.stop("p1");
});

it("tells whoever waits when the project can't sync here", async () => {
  const folderId = google.drive.add({ name: "Launch reel", parent: "root" }).id;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linker-edit-sync-now-"));
  const elsewhere = service("another-account");
  elsewhere.start("p1", dir, { folderId, accountId: "a1" });
  await expect(elsewhere.syncNow("p1")).rejects.toThrow("another Google account's Drive");
  elsewhere.stop("p1");
  await expect(elsewhere.syncNow("p1")).rejects.toThrow("doesn't sync the project");
});
