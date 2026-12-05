import * as path from "node:path";
import type { Answers, ChatItem, ContextUsage, Question } from "../../shared/protocol.ts";
import type { AppConfig } from "../config.ts";
import type { ItemPatch, TurnSink } from "./types.ts";

export const FIXTURES = path.join(import.meta.dirname, "fixtures");

export const testConfig: AppConfig = {
  port: 0,
  projectsDir: "C:\\projects",
  workspaceDir: "C:\\work",
  previewDir: "C:\\previews",
  transcriptsDir: "C:\\transcripts",
  toolsDir: "C:\\tools",
  tailscalePort: 8443,
  configFile: "C:\\linker-edit.config.json",
  settingsFile: "C:\\settings.json",
  libraryFile: "C:\\library.json",
  libraryCacheDir: "C:\\cache\\library",
  linker: { authServer: "https://clerk.example", appUrl: "https://app.example", mcpUrl: "https://mcp.example/mcp", file: "C:\\linker-account.json" },
  google: { client: null, file: "C:\\google-account.json" },
  connect: { file: "C:\\connect.json", sessionsFile: "C:\\connect-sessions.json" },
  apiToken: "test-token",
  resolveMcp: { command: "C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\ResolveMCP.exe" },
};

/** Collects a turn's chat items the way the app merges them, and answers approvals with `answer` and questions with `reply`. */
export function collectingSink(answer: (tool: string, input: unknown) => boolean = () => true, reply: (questions: Question[]) => Answers | null = () => null) {
  const items = new Map<string, ItemPatch>();
  const approvals: { tool: string; input: unknown }[] = [];
  const asked: Question[][] = [];
  const contexts: (ContextUsage | null)[] = [];
  const reads: string[] = [];
  let notices = 0;
  const upsert = (patch: ItemPatch) => items.set(patch.id, { ...items.get(patch.id), ...patch });
  const sink: TurnSink = {
    upsert,
    notice: (text, tone = "info") => upsert({ id: `notice-${notices++}`, kind: "notice", text, tone }),
    requestApproval: async (tool, input) => {
      approvals.push({ tool, input });
      return answer(tool, input);
    },
    askQuestions: async (questions) => {
      asked.push(questions);
      return reply(questions);
    },
    context: (usage) => contexts.push(usage),
    read: (id) => reads.push(id),
  };
  return { sink, approvals, asked, contexts, reads, items: () => [...items.values()] as ChatItem[] };
}
