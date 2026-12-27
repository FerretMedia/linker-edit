import { randomUUID } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseName } from "#shared/release-name.ts";
import type { DesktopToServer } from "#shared/protocol.ts";
import { PROJECT_KINDS, type WorksIn } from "#shared/project-kind.ts";
import { createApp } from "./app.ts";
import { createAppUpdates } from "./appUpdate.ts";
import { fileCollectionStore } from "./collections/store.ts";
import { APP_ROOT, loadConfigOrExit } from "./config.ts";
import { createGoogleAuth } from "./drive/auth.ts";
import { createDriveBrands } from "./drive/brands.ts";
import { createDriveClient } from "./drive/client.ts";
import { createResolveHandoff } from "./drive/handoff.ts";
import { createDriveSync } from "./drive/sync/service.ts";
import { createFigmaBridge, type FigmaBridge } from "@linker-edit/figma-mcp/bridge.ts";
import { writeFigmaPlugin } from "@linker-edit/figma-mcp/plugin.ts";
import { createGimp } from "@linker-edit/gimp-mcp/gimp.ts";
import { createGraphicHistory } from "./history/graphics.ts";
import { createHistory, readResolveSnapshot } from "./history/history.ts";
import { createServer } from "./http.ts";
import { fileLibraryStore } from "./library/folders.ts";
import { createLibrary } from "./library/library.ts";
import { ffmpegProbe } from "./library/scan.ts";
import { createLinker } from "./linker.ts";
import { createLinkerRelay } from "./linkerTools.ts";
import { createLinkerSkills } from "./skills/linkerSkills.ts";
import { prepareCloudflared } from "./connect/cloudflared.ts";
import { createConnect } from "./connect/connect.ts";
import { createSessions } from "./connect/sessions.ts";
import { createWebOrigins } from "./connect/webOrigins.ts";
import { createPreviewRenderer } from "./preview/preview.ts";
import { fileProjectStore } from "./projects/store.ts";
import { AGENTS, createFakeAgents } from "./providers/agents.ts";
import { createAntigravityInstaller } from "./providers/antigravity-install.ts";
import { createAntigravitySession } from "./providers/antigravity.ts";
import { createClaudeSession } from "./providers/claude.ts";
import { endAllAhead } from "./providers/claudeAhead.ts";
import { createCodexSession } from "./providers/codex.ts";
import { backupProject } from "@linker-edit/resolve-mcp/backups.ts";
import { applyTimeline } from "./resolve/versions.ts";
import { replayQuery } from "./providers/replay.ts";
import { createRemoteAccess } from "./remote.ts";
import { createResolveConnection } from "@linker-edit/resolve-mcp/connection.ts";
import { runResolveTool } from "./resolve/runTool.ts";
import { mainTimelineStills } from "./resolve/stills.ts";
import { createResolveProjects } from "./resolveProjects.ts";
import { checkResolve } from "./resolveStatus.ts";
import { prepareWorkspace } from "./rules.ts";
import { fileSettings } from "./settings.ts";
import { createStorage } from "./storage/storage.ts";
import { createStudy } from "./study/study.ts";
import { findFfmpeg, prepareTools, toolsReady } from "./transcribe/tools.ts";
import { createTranscriber } from "./transcribe/transcriber.ts";
import { isNewer, latestVersion, VERSION } from "./updates.ts";
import { hideChildWindows } from "./windowsHide.ts";
import { createUsage } from "./usage/summary.ts";

if (process.platform === "win32") hideChildWindows();

const config = loadConfigOrExit();

// Set to a recorded Claude turn (JSONL) to replay it instead of calling Claude: free turns for UI work. Graphic
// projects replay LINKER_EDIT_REPLAY_GRAPHIC and graphic design projects LINKER_EDIT_REPLAY_DESIGN when they're set.
const replay = process.env.LINKER_EDIT_REPLAY;
if (replay) console.log(`Replaying ${replay} instead of calling Claude`);
const replays: Record<WorksIn, string | undefined> = {
  resolve: replay,
  gimp: process.env.LINKER_EDIT_REPLAY_GRAPHIC ?? replay,
  figma: process.env.LINKER_EDIT_REPLAY_DESIGN ?? replay,
};

// GIMP for graphic projects. LINKER_EDIT_FAKE_GIMP, for tests, puts the stand-in bridge in its place, which logs every
// call to the file it names.
const fakeGimp = process.env.LINKER_EDIT_FAKE_GIMP;
const gimp = createGimp(
  fakeGimp
    ? {
        find: async () => ({ state: "found", console: process.execPath, app: process.execPath, version: "stand-in" }),
        command: () => ({ file: process.execPath, args: [fileURLToPath(import.meta.resolve("@linker-edit/gimp-mcp/fakeBridge.ts"))], env: { LINKER_EDIT_FAKE_GIMP_LOG: fakeGimp } }),
      }
    : {},
);

// Figma for graphic design projects: the files Linker-Edit's plugin runs in, and the plugin's folder the user imports
// in Figma, written for this port.
const figmaPlugin = path.join(path.dirname(config.configFile), "figma-plugin");
let figma: FigmaBridge | undefined;
try {
  figma = createFigmaBridge({ token: writeFigmaPlugin(figmaPlugin, { port: config.port, version: VERSION }) });
} catch (error) {
  console.error(`Couldn't write Linker-Edit's Figma plugin to ${figmaPlugin}:`, error);
}

// LINKER_EDIT_FAKE_AGENTS, for tests and screenshots, names a JSON file of each agent's check result, read with
// every check, in place of asking the agents' CLIs.
const fakeAgents = process.env.LINKER_EDIT_FAKE_AGENTS ? createFakeAgents(process.env.LINKER_EDIT_FAKE_AGENTS) : null;
const antigravityInstaller = fakeAgents
  ? undefined
  : createAntigravityInstaller({ toolsDir: config.toolsDir, override: config.antigravity, version: VERSION });

// The one connection to Resolve, through the MCP server Resolve Studio comes with. LINKER_EDIT_FAKE_RESOLVE, for tests,
// puts a stand-in in its place, with the project in the state file it names.
const resolve = createResolveConnection(
  process.env.LINKER_EDIT_FAKE_RESOLVE
    ? { command: process.execPath, args: [fileURLToPath(import.meta.resolve("@linker-edit/resolve-mcp/fixtures/fakeResolveMcp.mjs"))] }
    : { command: config.resolveMcp.command },
);
process.on("exit", () => resolve.close());

const remote = createRemoteAccess({ port: config.port, servePort: config.tailscalePort });
// The browser comes back to this server after signing in at Linker.
const linker = createLinker({ ...config.linker, redirectUri: `http://127.0.0.1:${config.port}/api/linker/callback` });
// Claude Code lists Linker's tools only when it starts.
linker.onStatus(endAllAhead);
// Google Drive, where the Drive sync keeps projects; only in a build with Linker-Edit's Google client.
const google = config.google.client ? createGoogleAuth({ ...config.google, client: config.google.client }) : undefined;
// Projects this computer mirrors sync with Drive through Linker-Edit's own engine, not Google Drive for desktop.
const drive = google && createDriveClient({ token: google.token, url: config.google.url });
const driveSync = google && drive && createDriveSync({ drive, accountId: google.accountId, computer: os.hostname() });
google?.onStatus(() => driveSync?.wake());
const settings = fileSettings(config.settingsFile);
// One device edits a project on Drive at a time: this computer, another one, or the iPad.
const handoff =
  drive &&
  driveSync &&
  createResolveHandoff({
    drive,
    syncNow: driveSync.syncNow,
    me: { computerId: settings.load().computerId ?? newComputerId(), name: os.hostname(), kind: "desktop" },
  });

function newComputerId(): string {
  const computerId = randomUUID();
  settings.save({ computerId });
  return computerId;
}
// Linker Connect: up to 3 of your edit computers at their own addresses at Linker, through Cloudflare Tunnels.
const connectSessions = createSessions({ file: config.connect.sessionsFile });
const connect = createConnect({
  file: config.connect.file,
  port: config.port,
  linker,
  appUrl: config.linker.appUrl,
  sessions: connectSessions,
  prepare: (onPercent) => prepareCloudflared(config.toolsDir, config.connect.cloudflared, onPercent),
  // Linker lists it for your own web address, which tries Tailscale before the tunnel.
  tailnetUrl: () => {
    const status = remote.status();
    return status.state === "on" ? status.url : status.state === "off" || status.state === "unavailable" ? null : undefined;
  },
});
remote.onStatus(() => connect.tailnetChanged());
// The web addresses where you put Linker-Edit's UI yourself and allowed them at Linker.
const webOrigins = createWebOrigins({ linker, appUrl: config.linker.appUrl });

// The desktop app started this server and talks to it over IPC: its own updates go through here.
const appUpdates =
  process.env.LINKER_EDIT_DESKTOP && process.send
    ? createAppUpdates({ send: (message) => process.send?.(message), busy: () => app.busy() })
    : undefined;
if (appUpdates) process.on("message", (message: DesktopToServer) => appUpdates.receive(message));

const transcriber = createTranscriber({
  dir: config.transcriptsDir,
  prepare: (onProgress, signal) => prepareTools(config.toolsDir, config.whisperCli, onProgress, signal),
  ready: () => toolsReady(config.toolsDir, config.whisperCli),
});

const app = createApp({
  version: VERSION,
  store: fileProjectStore({ root: config.projectsDir, legacyDir: config.workspaceDir }),
  // Workspaces and series live next to the config: ~/LinkerEdit/collections.json and collections/.
  collections: fileCollectionStore({ root: path.dirname(config.configFile) }),
  skills: [{ label: "Linker-Edit", dir: path.join(APP_ROOT, "skills") }],
  ownSkills: path.join(path.dirname(config.configFile), "skills"),
  linkerSkills: {
    api: createLinkerSkills({ appUrl: config.linker.appUrl, accessToken: linker.accessToken }),
    bin: path.join(path.dirname(config.configFile), "skills-bin"),
  },
  templates: path.join(path.dirname(config.configFile), "templates"),
  // Codex reads the project's rules from AGENTS.md, written before each turn (prepareFolder).
  createSession: (provider, approvalMode, dir, resumeId, rules, scope, choice) => {
    const projectConfig = { ...config, workspaceDir: dir };
    const { worksIn } = PROJECT_KINDS[scope.kind];
    const replayed = worksIn ? replays[worksIn] : replay;
    if (replayed) {
      return createClaudeSession(projectConfig, approvalMode, { runQuery: replayQuery(replayed), resumeId, rules, scope, choice });
    }
    switch (provider) {
      case "claude":
        return createClaudeSession(projectConfig, approvalMode, { resumeId, rules, scope, choice });
      case "codex":
        return createCodexSession(projectConfig, approvalMode, resumeId, scope, choice);
      case "antigravity":
        return createAntigravitySession(projectConfig, approvalMode, { resumeId, rules, scope, choice, version: VERSION });
    }
  },
  checkResolve: () => checkResolve(resolve),
  probeAgent: fakeAgents
    ? fakeAgents.probe
    : (provider) => AGENTS[provider].probe(VERSION, { toolsDir: config.toolsDir, antigravity: config.antigravity }),
  agentInstallers: fakeAgents ? fakeAgents.installers : { antigravity: antigravityInstaller },
  histories: {
    // A replayed turn never touched Resolve, so there is nothing to save.
    resolve: replay ? undefined : (dir, checkProject) => createHistory({ dir, readSnapshot: (scope) => readResolveSnapshot(resolve, scope), checkProject }),
    // A replayed graphic turn changes the stand-in GIMP's files like a real one.
    gimp: createGraphicHistory,
  },
  preview: createPreviewRenderer({ dir: config.previewDir, connection: resolve, ffmpeg: findFfmpeg }),
  timelineStills: (projectDir, dir, count) => mainTimelineStills(resolve, projectDir, dir, count),
  resolveProjects: createResolveProjects(resolve),
  resolveTools: (tool, input, dir, signal) =>
    runResolveTool(resolve, tool, input, { dir, signal, transcribe: (files, language) => transcriber.transcribe(files, language) }),
  // A replayed turn never touches Resolve, so there is nothing to back up.
  backupProject: replay ? undefined : (dir) => backupProject(resolve, dir),
  applyTimeline: (dir, timelineId) => applyTimeline(resolve, dir, timelineId),
  prepareFolder: prepareWorkspace,
  transcriber,
  // Measurements and contact sheets of example videos, next to the library's cache.
  study: createStudy({
    dir: path.join(path.dirname(config.libraryCacheDir), "study"),
    ffmpeg: findFfmpeg,
    transcribe: (files, language) => transcriber.transcribe(files, language),
  }),
  remote,
  linker,
  linkerTools: createLinkerRelay({ accessToken: linker.accessToken, mcpUrl: config.linker.mcpUrl, unlisted: endAllAhead }),
  google,
  driveSync,
  handoff,
  driveBrands: google && drive && ((host) => createDriveBrands({ drive, accountId: google.accountId, host })),
  connect,
  settings,
  setup: {
    configFile: config.configFile,
    folders: { projects: config.projectsDir, previews: config.previewDir, transcripts: config.transcriptsDir, tools: config.toolsDir },
    resolveMcp: config.resolveMcp.command,
  },
  appUpdates,
  library: createLibrary({ store: fileLibraryStore(config.libraryFile), cacheDir: config.libraryCacheDir, probe: ffmpegProbe(findFfmpeg) }),
  gimp,
  ...(figma ? { figma: { bridge: figma, folder: figmaPlugin } } : {}),
  usage: createUsage({ ratesFile: path.join(path.dirname(config.libraryCacheDir), "usage-model-rates.json"), version: VERSION }),
  storage: createStorage({ dataDir: path.dirname(config.configFile), file: path.join(path.dirname(config.configFile), "storage.json") }),
});

export const url = `http://127.0.0.1:${config.port}`;
export const server = createServer(app, path.join(APP_ROOT, "build"), config.apiToken, remote, linker, {
  ...connect,
  sessions: connectSessions,
  webOrigins,
}, google, figma);

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${config.port} is already in use. Is another Linker-Edit server still running?`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

server.listen(config.port, "127.0.0.1", () => {
  console.log(`Linker-Edit ${releaseName(VERSION)} on ${url}`);
  console.log(`Projects: ${config.projectsDir}`);
  // Tailscale keeps Serve on across restarts, so remote access may already be on.
  void remote.refresh().then(() => {
    const status = remote.status();
    if (status.state === "on") console.log(`Remote access: ${status.url} (for ${status.owner})`);
  });
  void app.refreshResolve();
  app.prepareTranscription();
  // Picks up files added to library folders while Linker-Edit was closed; unchanged files aren't measured again.
  void app.scanLibrary();
  void linker.refresh();
  // Linker Connect stays on across restarts, like Tailscale's remote access.
  connect.start();
  setInterval(() => {
    if (!app.busy()) void app.refreshResolve();
  }, 15_000);
});

// A checkout runs as 0.0.0 and has nothing to update to. The desktop app updates itself instead.
if (VERSION !== "0.0.0" && !process.env.LINKER_EDIT_DESKTOP) {
  const checkForUpdate = () =>
    void latestVersion().then((latest) => app.setUpdate(latest && isNewer(latest, VERSION) ? latest : null));
  checkForUpdate();
  setInterval(checkForUpdate, 24 * 60 * 60 * 1000);
}
