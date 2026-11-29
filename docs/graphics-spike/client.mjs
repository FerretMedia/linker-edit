import net from "node:net";
import readline from "node:readline";

const out = process.env.SPIKE_OUT;
const sock = net.connect(9931, "127.0.0.1");
const lines = readline.createInterface({ input: sock });
const it = lines[Symbol.asyncIterator]();
async function call(op, ...args) {
  const t0 = performance.now();
  sock.write(JSON.stringify({ op, args }) + "\n");
  const { value } = await it.next();
  console.log(op, value, `roundtrip ${Math.round(performance.now() - t0)}ms`);
}
await new Promise((r) => sock.once("connect", r));
await call("open", `${out}/filled.xcf`);
for (const t of ["ONE", "TWO WORDS", "THREE LONGER WORDS"]) {
  await call("set_text", `${out}/filled.xcf`, "{title}", t);
  await call("render", `${out}/filled.xcf`, `${out}/warm-${t.length}.png`);
}
await call("quit");
sock.end();
