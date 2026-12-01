import { query, type ModelInfo, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ModelOption } from "../../shared/protocol.ts";

// The SDK names no default effort; Claude's API runs at high when none is sent.
const DEFAULT_EFFORT = "high";

/**
 * Claude lists its default as a row of its own ("Default (recommended)") next to the model it runs. That row
 * is left out and the model it runs goes first, since a choice with no model runs the list's first.
 */
export function parseClaudeModels(models: ModelInfo[]): ModelOption[] {
  const alias = models.find((model) => model.value === "default");
  const target = alias && models.find((model) => model !== alias && model.resolvedModel === alias.resolvedModel);
  const ordered = target ? [target, ...models.filter((model) => model !== alias && model !== target)] : models;
  return ordered.map((model) => {
    const efforts = model.supportedEffortLevels ?? [];
    return { id: model.value, name: model.displayName, efforts, defaultEffort: efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : null };
  });
}

// A prompt that never comes keeps the session open just long enough to ask it for its models.
async function* noPrompt(): AsyncGenerator<SDKUserMessage> {
  await new Promise(() => {});
}

export async function listClaudeModels(): Promise<ModelOption[]> {
  const run = query({ prompt: noPrompt(), options: {} });
  try {
    return parseClaudeModels(await run.supportedModels());
  } finally {
    run.close();
  }
}
