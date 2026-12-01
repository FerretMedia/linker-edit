import { query, type ModelInfo, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ModelOption } from "../../shared/protocol.ts";

// The SDK names no default effort; Claude's API runs at high when none is sent.
const DEFAULT_EFFORT = "high";

export function parseClaudeModels(models: ModelInfo[]): ModelOption[] {
  return models.map((model) => {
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
