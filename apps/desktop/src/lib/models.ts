import type { AgentModel, AgentStatus } from "#shared/protocol.ts";
import { PROVIDER_LABEL } from "#lib/labels.ts";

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
