// Resolve can't look a clip up by its id: a script has to ask clip after clip. So the connection remembers the frame
// each clip was last seen at, and passes it to the scripts, whose items_by_id (scripts/common.py) asks there first.
import type { ResolveConnection } from "./connection.ts";

type RunScript = ResolveConnection["runScript"];

/** Past this many clips at once a script gains little from their places, and gets longer by them. */
const MOST_CLIPS = 100;
/** Clips remembered before starting over, so a long session doesn't grow without end. */
const MOST_REMEMBERED = 100_000;

/** runScript, remembering where the clips in each result start and passing it on as ARGS["starts"] for those in args. */
export function rememberingClipStarts(run: RunScript): RunScript {
  const starts = new Map<string, number>();

  function learn(value: unknown): void {
    if (typeof value !== "object" || value === null) return;
    const { id, start } = value as { id?: unknown; start?: unknown };
    if (typeof id === "string" && typeof start === "number") {
      if (starts.size >= MOST_REMEMBERED) starts.clear();
      starts.set(id, start);
    }
    for (const child of Object.values(value)) learn(child);
  }

  function* known(value: unknown): Generator<[string, number]> {
    if (typeof value === "string") {
      const start = starts.get(value);
      if (start !== undefined) yield [value, start];
    } else if (typeof value === "object" && value !== null) {
      for (const child of Object.values(value)) yield* known(child);
    }
  }

  return async <T>(name: string, args?: unknown, timeoutSeconds?: number) => {
    const seen = Object.fromEntries(known(args));
    const few = Object.keys(seen).length > 0 && Object.keys(seen).length <= MOST_CLIPS;
    const result = await run<T>(name, few ? { ...(args as object), starts: seen } : args, timeoutSeconds);
    learn(result);
    return result;
  };
}
