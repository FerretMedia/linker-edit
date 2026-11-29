// The "linker_cool" MCP server agents get: Linker's own tools (mcp.linker.cool) for the Linker account signed in to
// Linker-Edit. It runs as the agent's child process and hands every message to the Linker-Edit server, which holds
// the sign-in and asks the user before changes (server/linkerTools.ts).
import { createInterface } from "node:readline";
import { postApi } from "./api.ts";

/** Named with every message, so the Linker-Edit server knows whose turn it is. */
const THREAD = process.env.LINKER_EDIT_THREAD || undefined;

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function relay(line: string) {
  let message: { id?: unknown } | null;
  try {
    message = JSON.parse(line) as { id?: unknown } | null;
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const fail = (text: string) => {
    if (message?.id !== undefined) send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: text } });
  };
  try {
    const response = await postApi("/api/linker-mcp", { message, thread: THREAD });
    const reply = JSON.parse(response.text) as { error?: string } | null;
    if (response.status !== 200) fail(reply?.error ?? response.text);
    else if (reply) send(reply);
  } catch (error) {
    fail(`Linker-Edit isn't reachable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim()) void relay(line);
});
