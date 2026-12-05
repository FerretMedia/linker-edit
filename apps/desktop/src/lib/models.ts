import { isAgentInstalling, type AgentModel, type AgentStatus, type Provider } from "#shared/protocol.ts";
import { PROVIDER_LABEL } from "#lib/labels.ts";
import { agentStatusLine } from "#lib/settings.ts";

const EFFORT_LABEL: Record<string, string> = { xhigh: "Extra high" };

/** "xhigh" → "Extra high", "low" → "Low": an effort as the CLI names it, in words. */
export const effortLabel = (effort: string) => EFFORT_LABEL[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);

/** The model a choice runs: the one picked, or the CLI's default. Undefined when the CLI hasn't listed it. */
export const listedModel = (agent: AgentStatus | undefined, model: string | null | undefined) =>
  agent?.models?.find((each) => (model ? each.id === model : each.isDefault));

/** The model an agent's new threads start with: the one set in Settings → Agents, or the CLI's default. */
export const startingModel = (agent: AgentStatus) => agent.newThreads?.model ?? agent.models?.find((each) => each.isDefault)?.id;

/** Whether the composer's menu offers a model: one not hidden, or the one new threads start with. */
export const inPicker = (agent: AgentStatus, id: string) => id === startingModel(agent) || !agent.hiddenModels?.includes(id);

/** A model's efforts as a picker offers them; "" picks none, for a CLI that doesn't say which effort is its default. */
export const effortOptions = (model: AgentModel) => [
  ...(model.defaultEffort ? [] : [{ value: "", label: "Default" }]),
  ...model.efforts.map((value) => ({ value, label: effortLabel(value) })),
];

/** The effort a choice runs at, in words; null when its model takes none. */
export function effortShown(model: AgentModel | undefined, effort: string | null | undefined): string | null {
  if (effort) return effortLabel(effort);
  if (!model?.efforts.length) return null;
  return model.defaultEffort ? effortLabel(model.defaultEffort) : "Default";
}

/** The effort kept when the model changes: the same one, when the new model takes it. */
export const keptEffort = (model: AgentModel | undefined, effort: string | null | undefined) => (effort && model?.efforts.includes(effort) ? effort : undefined);

/** "Claude · Opus 5.5 · High": an agent and what its new threads start with. */
export function startsWith(agent: AgentStatus): string {
  const { model, effort } = agent.newThreads ?? {};
  const listed = listedModel(agent, model);
  const shown = effortShown(listed, effort);
  return [PROVIDER_LABEL[agent.provider], listed?.name ?? model, shown === "Default" ? null : shown].filter(Boolean).join(" · ");
}

/** A row of the composer's model picker: a model its agent offers, or the agent alone when its CLI lists none. */
export interface PickerRow {
  provider: Provider;
  model: AgentModel | null;
}

/** An agent in the model picker's rail, with the rows its tab lists. */
export interface PickerAgent {
  provider: Provider;
  /** Why it can't be picked: it's off, not installed or installing. Null when it can. */
  blocked: string | null;
  /** How it is when it isn't ready, such as "Signed out"; it can still be picked. */
  status: string | null;
  rows: PickerRow[];
}

export type PickerTab = Provider | "favorites";

/** Older servers send no agents and list no models: then only these can be picked. */
const OLDER_SERVER_AGENTS: readonly Provider[] = ["claude", "codex"];

/** A model of an agent, as stars are kept: "claude:claude-opus-5-5". */
export const modelKey = (provider: Provider, id: string) => `${provider}:${id}`;

/** The picker's rail: each agent with what it offers, in the server's order. */
export function pickerAgents(agents: AgentStatus[] | undefined, provider: Provider, model: string | null | undefined): PickerAgent[] {
  if (!agents) return OLDER_SERVER_AGENTS.map((each) => ({ provider: each, blocked: null, status: null, rows: [{ provider: each, model: null }] }));
  return agents.map((agent) => {
    const label = PROVIDER_LABEL[agent.provider];
    const blocked =
      agent.state === "disabled"
        ? `${label} is off in Settings → Agents`
        : isAgentInstalling(agent.install)
          ? `${label} is installing`
          : agent.state === "not_installed"
            ? `${label} isn't installed`
            : null;
    if (blocked) return { provider: agent.provider, blocked, status: null, rows: [] };
    const current = agent.provider === provider ? (model ?? listedModel(agent, null)?.id) : undefined;
    // A hidden model still shows in the thread that runs it.
    const offered = (agent.models ?? []).filter((each) => inPicker(agent, each.id) || each.id === current);
    // The thread's own model still shows when the CLI no longer lists it.
    const unlisted = current && offered.length && !offered.some((each) => each.id === current) ? [{ id: current, name: current, efforts: [] }] : [];
    const models: (AgentModel | null)[] = offered.length ? [...offered, ...unlisted] : [null];
    return {
      provider: agent.provider,
      blocked: null,
      // A signed-out one can still be picked: a message checks again, in case it signed in since.
      status: agent.state === "ready" || agent.state === "checking" ? null : agentStatusLine(agent).title,
      rows: models.map((each) => ({ provider: agent.provider, model: each })),
    };
  });
}

/**
 * What a tab of the picker lists, as in T3 Code: an agent's starred models first, then the rest in its CLI's order;
 * Favorites in agent order, then the CLI's; and a search ranks every agent's models.
 */
export function pickerRows(agents: PickerAgent[], tab: PickerTab, starred: ReadonlySet<string>, query: string): PickerRow[] {
  const isStarred = (row: PickerRow) => !!row.model && starred.has(modelKey(row.provider, row.model.id));
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length) return searchRows(agents.flatMap((agent) => agent.rows), words, isStarred);
  if (tab === "favorites") return agents.flatMap((agent) => agent.rows.filter(isStarred));
  const rows = agents.find((agent) => agent.provider === tab)?.rows ?? [];
  return [...rows.filter(isStarred), ...rows.filter((row) => !isStarred(row))];
}

// T3 Code's model search (packages/client-runtime/src/modelSearch.ts): every word has to match the name, the agent
// or the id, a word matching earlier in that list ranking higher; the whole name ranks first, and a starred model
// ranks as if it matched a little better.
const EXACT_NAME_SCORE = -1000;
const STARRED_BOOST = 24;

function searchRows(rows: PickerRow[], words: string[], isStarred: (row: PickerRow) => boolean): PickerRow[] {
  return rows
    .flatMap((row, order) => {
      const score = searchScore(row, words);
      if (score === null) return [];
      const starred = isStarred(row);
      return [{ row, order, starred, score: starred ? score - STARRED_BOOST : score }];
    })
    .sort((a, b) => a.score - b.score || Number(b.starred) - Number(a.starred) || a.order - b.order)
    .map((each) => each.row);
}

function searchScore(row: PickerRow, words: string[]): number | null {
  const name = (row.model?.name ?? PROVIDER_LABEL[row.provider]).toLowerCase().replace(/\s+/gu, " ");
  if (words.join(" ") === name) return EXACT_NAME_SCORE;
  const fields = [name, row.provider, `${name} ${row.provider}`, ...(row.model ? [row.model.id.toLowerCase()] : [])];
  let score = 0;
  for (const word of words) {
    const scores = fields.flatMap((field, index) => fieldScore(field, word, index * 10) ?? []);
    if (!scores.length) return null;
    score += Math.min(...scores);
  }
  return score;
}

function fieldScore(field: string, word: string, base: number): number | null {
  if (field === word) return base;
  if (field.startsWith(word)) return base + 2;
  if ([" ", "-", "_", "/"].some((marker) => field.includes(marker + word))) return base + 4;
  if (field.includes(word)) return base + 6;
  if (word.length < 3) return null;
  // Its letters in order with others between them: the fewer between, the better.
  let at = -1;
  let between = 0;
  for (const letter of word) {
    const next = field.indexOf(letter, at + 1);
    if (next === -1) return null;
    if (at !== -1) between += next - at - 1;
    at = next;
  }
  return base + 100 + between * 4;
}
