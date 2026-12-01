import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as readline from "node:readline";
import type { ModelOption } from "../../shared/protocol.ts";
import { VERSION } from "../updates.ts";

/** One model in the result of the Codex app server's model/list. */
interface CodexModel {
  model: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
  defaultReasoningEffort: string | null;
  isDefault: boolean;
}

export function parseCodexModels(models: CodexModel[]): ModelOption[] {
  return models
    .filter((model) => !model.hidden)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map((model) => ({
      id: model.model,
      name: model.displayName,
      efforts: model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
      defaultEffort: model.defaultReasoningEffort,
    }));
}

const TARGETS: Record<string, string> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

/** The Codex program @openai/codex-sdk runs, found the way it finds it. */
export function codexBinary(): string {
  const platform = `${process.platform}-${process.arch}`;
  const target = TARGETS[platform];
  if (!target) throw new Error(`Codex doesn't run on ${platform}.`);
  const cli = createRequire(createRequire(import.meta.resolve("@openai/codex-sdk")).resolve("@openai/codex/package.json"));
  const vendor = path.join(path.dirname(cli.resolve(`@openai/codex-${platform}/package.json`)), "vendor", target);
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  const binary = [path.join(vendor, "bin", name), path.join(vendor, "codex", name)].find((file) => fs.existsSync(file));
  if (!binary) throw new Error(`Couldn't find the Codex program in ${vendor}.`);
  return binary;
}

/** Asks the Codex app server for its models over JSON-RPC on stdio, page by page. */
export async function listCodexModels(server = { command: codexBinary(), args: ["app-server"] }, timeoutMs = 30_000): Promise<ModelOption[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(server.command, server.args, { stdio: ["pipe", "pipe", "ignore"] });
    const models: CodexModel[] = [];
    let done = false;
    const timer = setTimeout(() => finish(new Error("Codex didn't list its models in time.")), timeoutMs);

    function finish(error: Error | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(error);
      else resolve(parseCodexModels(models));
    }
    const write = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);

    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      let message: { id?: number; result?: { data: CodexModel[]; nextCursor: string | null }; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.id === undefined) return;
      if (message.error) return finish(new Error(message.error.message ?? "Codex couldn't list its models."));
      if (message.id === 1) {
        write({ method: "initialized" });
        write({ id: 2, method: "model/list", params: {} });
        return;
      }
      models.push(...message.result!.data);
      const cursor = message.result!.nextCursor;
      if (cursor) write({ id: message.id + 1, method: "model/list", params: { cursor } });
      else finish(null);
    });
    child.on("error", finish);
    child.stdin.on("error", finish);
    child.on("exit", (code) => finish(new Error(`Codex stopped (${code}) before listing its models.`)));
    write({ id: 1, method: "initialize", params: { clientInfo: { name: "linker-edit", title: "Linker-Edit", version: VERSION } } });
  });
}
