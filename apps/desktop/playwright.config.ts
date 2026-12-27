import { defineConfig } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";
import { E2E_DRIVE_PROJECT, FAKE_GOOGLE_CLIENT, FAKE_GOOGLE_PORT, FAKE_GOOGLE_USER } from "./e2e/fake-google.ts";
import { FAKE_LINKER_PORT, signedInAccount } from "./e2e/fake-linker.ts";
import { E2E_HOME, HOME_ENV } from "./e2e/home.ts";
import { E2E_DIR, PORTS } from "./e2e/place.ts";

// The e2e server gets its own port and workspace, and replays a recorded Claude turn: no tokens spent.
const port = PORTS.app;
const dir = E2E_DIR;
const configFile = path.join(dir, "linker-edit.config.json");
// Fresh each run: the server keeps its projects and threads across restarts. Only in the main process:
// each test worker loads this file again, while the server is already using the folder.
if (!process.env.TEST_WORKER_INDEX) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(E2E_HOME, { recursive: true });
  // Every folder inside this one, never the user's ~/LinkerEdit; and no ResolveMCP, so a Resolve open on this computer
  // is never touched, as on CI.
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      port,
      workspaceDir: path.join(dir, "workspace"),
      projectsDir: path.join(dir, "projects"),
      previewDir: path.join(dir, "previews"),
      transcriptsDir: path.join(dir, "transcripts"),
      toolsDir: path.join(dir, "tools"),
      whisperCli: path.join(dir, "tools", "whisper-cli"),
      resolveMcp: "",
      // Signed in at a fake Linker, whose orgs are the brands.
      linkerAuthServer: `http://127.0.0.1:${FAKE_LINKER_PORT}`,
      linkerAppUrl: `http://127.0.0.1:${FAKE_LINKER_PORT}`,
      // Google Drive's sign-in goes to a fake Google.
      googleUrl: `http://127.0.0.1:${FAKE_GOOGLE_PORT}`,
    }),
  );
  fs.writeFileSync(path.join(dir, "linker-account.json"), JSON.stringify(signedInAccount()));
  // An install from before projects: its working folder becomes the first project, which the tests start in.
  fs.mkdirSync(path.join(dir, "workspace"));
  // A video editor's speech engine downloads by itself: these stand for it.
  fs.mkdirSync(path.join(dir, "tools", "models"), { recursive: true });
  for (const file of ["whisper-cli", "models/ggml-large-v3-turbo-q8_0.bin", "models/ggml-silero-v5.1.2.bin"]) fs.writeFileSync(path.join(dir, "tools", file), "");
  // All agents signed in, without asking this computer's CLIs: CI has none signed in.
  const signedIn = (version: string, plan: string) => ({ state: "ready", version, account: { email: "editor@example.com", plan } });
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  fs.writeFileSync(
    path.join(dir, "agents.json"),
    JSON.stringify({
      claude: {
        ...signedIn("2.1.316", "Claude Max"),
        models: [
          { id: "claude-opus-5-5", name: "Opus 5.5", efforts, isDefault: true },
          { id: "claude-fable-5-2", name: "Fable 5.2", efforts },
        ],
      },
      codex: signedIn("0.166.0", "ChatGPT Plus"),
      antigravity: { state: "ready", version: "1.5.20", account: null },
    }),
  );
  // A teammate's project folder to add through the folder picker.
  fs.mkdirSync(path.join(dir, "team", "Promo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "team", "Promo", "linker-edit.json"), JSON.stringify({ version: 1, name: "Promo", resolve: null }));
  // A project on the fake Google's Drive that this computer mirrors, with nothing downloaded yet.
  const reel = path.join(dir, "team", "Launch reel");
  fs.mkdirSync(path.join(reel, ".linker-edit"), { recursive: true });
  const drive = { folderId: E2E_DRIVE_PROJECT.folderId, accountId: FAKE_GOOGLE_USER.permissionId };
  fs.writeFileSync(path.join(reel, "linker-edit.json"), JSON.stringify({ version: 1, name: "Launch reel", resolve: null, drive }));
  fs.writeFileSync(path.join(reel, ".linker-edit", "local.json"), JSON.stringify({ mirror: { state: "mirrored" } }));
  // A music folder for the library, with one second of a quiet tone.
  fs.mkdirSync(path.join(dir, "music"), { recursive: true });
  fs.writeFileSync(path.join(dir, "music", "Tone.wav"), toneWav());
  // An editor's assets folder, with a folder for each kind of file, for the library to sort.
  for (const [folder, file] of [["Music", "Song.wav"], ["SoundEffects", "Whoosh.wav"], ["VideoFX", "Light leak.mov"], ["Images", "Logo.png"], ["Misc", "notes.txt"]] as const) {
    fs.mkdirSync(path.join(dir, "video-editing", folder), { recursive: true });
    fs.writeFileSync(path.join(dir, "video-editing", folder, file), file.endsWith(".wav") ? toneWav() : "");
  }
}

function toneWav(rate = 8000): Buffer {
  const data = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i += 1) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export default defineConfig({
  testDir: "e2e",
  // A busy computer or CI runner takes several times as long as an idle one; a pass never waits for these.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Playwright takes half the cores, which on a CI runner leaves two idle.
  workers: process.env.CI ? "100%" : undefined,
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: [
    { command: `node e2e/fake-linker.ts ${FAKE_LINKER_PORT}`, url: `http://127.0.0.1:${FAKE_LINKER_PORT}/health`, reuseExistingServer: false },
    { command: `node e2e/fake-google.ts ${FAKE_GOOGLE_PORT}`, url: `http://127.0.0.1:${FAKE_GOOGLE_PORT}/health`, reuseExistingServer: false },
    {
      command: "node scripts/build-for-e2e.ts && node server/index.ts",
      url: `http://127.0.0.1:${port}`,
      reuseExistingServer: false,
      // It builds first, which on a busy computer passes the default minute.
      timeout: 180_000,
      env: {
        ...HOME_ENV,
        LINKER_EDIT_CONFIG: configFile,
        LINKER_EDIT_REPLAY: path.join("server", "providers", "fixtures", "claude-turn.jsonl"),
        LINKER_EDIT_REPLAY_GRAPHIC: path.join("server", "providers", "fixtures", "claude-graphic-turn.jsonl"),
        LINKER_EDIT_REPLAY_DESIGN: path.join("server", "providers", "fixtures", "claude-design-turn.jsonl"),
        LINKER_EDIT_FAKE_AGENTS: path.join(dir, "agents.json"),
        // A stand-in for GIMP, which logs each call here.
        LINKER_EDIT_FAKE_GIMP: path.join(dir, "fake-gimp.jsonl"),
        LINKER_EDIT_GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT.id,
        LINKER_EDIT_GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT.secret,
      },
    },
  ],
});
