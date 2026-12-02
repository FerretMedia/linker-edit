import type { AgentChoice, AppMeta, ModelOption, Provider } from "#shared/protocol.ts";

export const PROVIDERS: readonly Provider[] = ["claude", "codex"];

export interface ModelRow {
  provider: Provider;
  model: ModelOption;
  /** As in AppMeta.favoriteModels. */
  key: string;
}

export const modelKey = (provider: Provider, id: string) => `${provider}:${id}`;

/** The model a choice runs: the one it names, or its provider's default. Undefined until the list is known. */
export function chosenModel(models: AppMeta["models"], agent: AgentChoice): ModelOption | undefined {
  const list = models[agent.provider];
  if (!Array.isArray(list)) return undefined;
  return agent.model === null ? list[0] : list.find((model) => model.id === agent.model);
}

/** Another model keeps the picked effort when it has that level, and runs at its own default otherwise. */
export function pickModel(agent: AgentChoice, provider: Provider, model: ModelOption): AgentChoice {
  return { provider, model: model.id, effort: agent.effort !== null && model.efforts.includes(agent.effort) ? agent.effort : null };
}

/**
 * A rail tab's models in the order the providers list them, so starring never moves a row. A search looks
 * through every provider's models instead.
 */
export function modelRows(models: AppMeta["models"], tab: Provider | "favorites", favorites: ReadonlySet<string>, query: string): ModelRow[] {
  const rows = PROVIDERS.flatMap((provider) => {
    const list = models[provider];
    return Array.isArray(list) ? list.map((model) => ({ provider, model, key: modelKey(provider, model.id) })) : [];
  });
  const words = query.trim().toLowerCase();
  if (words) return rows.filter(({ model }) => `${model.name} ${model.id}`.toLowerCase().includes(words));
  return rows.filter((row) => (tab === "favorites" ? favorites.has(row.key) : row.provider === tab));
}
