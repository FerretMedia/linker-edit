// GIMP on this computer, for graphic projects: whether it's installed, the one worker every project's graphic tools
// run in, and opening a graphic in the user's own GIMP.
import { spawn } from "node:child_process";
import { findGimp, GIMP_DOWNLOAD_URL, type FoundGimp } from "./find.ts";
import type { RenderPreview } from "./templates.ts";
import { runGraphicTool, type GraphicProject } from "./tools.ts";
import { createGimpWorker, gimpBridgeCommand, type BridgeCommand, type GimpWorker } from "./worker.ts";

/** GIMP on this computer: still being looked for, or what the look found. */
export type GimpStatus = { state: "checking" } | FoundGimp;

export interface Gimp {
  status(): GimpStatus;
  /** Looks for GIMP again, as after the user installed it. */
  check(): Promise<GimpStatus>;
  onStatus(listener: () => void): void;
  /** Runs a graphic tool on a project's graphics; GIMP starts with the first call, and calls queue. */
  run(tool: string, input: Record<string, unknown>, project: GraphicProject): Promise<{ text: string; isError: boolean; images?: string[] }>;
  /** Renders a template's preview, in the same worker. */
  preview: RenderPreview;
  /** Opens a graphic in the user's own GIMP, on this computer. */
  open(file: string): void;
  close(): void;
}

export interface GimpOptions {
  find?: () => Promise<FoundGimp>;
  /** How the worker starts: gimp-console running bridge.py, or a stand-in in tests. */
  command?: (gimp: Extract<GimpStatus, { state: "found" }>) => BridgeCommand;
}

export function createGimp({ find = findGimp, command = (gimp) => gimpBridgeCommand(gimp.console) }: GimpOptions = {}): Gimp {
  let status: GimpStatus = { state: "checking" };
  let worker: { console: string; gimp: GimpWorker } | null = null;
  const listeners: (() => void)[] = [];

  async function check(): Promise<GimpStatus> {
    status = await find().catch((): FoundGimp => ({ state: "not_installed", download: GIMP_DOWNLOAD_URL }));
    if (worker && (status.state !== "found" || status.console !== worker.console)) {
      worker.gimp.close();
      worker = null;
    }
    for (const listener of listeners) listener();
    return status;
  }

  /** The one worker, made when GIMP is installed; null when it isn't. */
  async function started(): Promise<GimpWorker | null> {
    const found = status.state === "found" ? status : await check();
    if (found.state !== "found") return null;
    worker ??= { console: found.console, gimp: createGimpWorker({ command: command(found) }) };
    return worker.gimp;
  }

  return {
    status: () => status,
    check,
    onStatus: (listener) => void listeners.push(listener),
    async run(tool, input, project) {
      const gimp = await started();
      if (!gimp) {
        return { text: `GIMP isn't installed on this computer. Graphic projects need GIMP 3.2 or newer (${GIMP_DOWNLOAD_URL}): ask the user to install it.`, isError: true };
      }
      return runGraphicTool(tool, input, { ...project, gimp });
    },
    async preview(args) {
      const gimp = await started();
      if (!gimp) throw new Error(`GIMP isn't installed on this computer, so it can't render a preview.`);
      return gimp.call("preview", args);
    },
    open(file) {
      if (status.state !== "found") throw new Error(`GIMP isn't installed on this computer. Get it at ${GIMP_DOWNLOAD_URL}`);
      // Started by a process that ends at once, so the user's GIMP isn't this server's child: the desktop app stops its
      // server by ending its process tree, which would close GIMP with the user's unsaved work.
      const start = `require("node:child_process").spawn(${JSON.stringify(status.app)}, [${JSON.stringify(file)}], { detached: true, stdio: "ignore" }).unref();`;
      const child = spawn(process.execPath, ["-e", start], { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", (error) => console.error(`Couldn't open ${file} in GIMP: ${error.message}`));
      child.unref();
    },
    close() {
      worker?.gimp.close();
      worker = null;
    },
  };
}
