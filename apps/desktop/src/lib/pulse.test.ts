import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "#shared/protocol.ts";
import { Pulse } from "./pulse.ts";

const pong: ServerMessage = { type: "pong" };
const toast: ServerMessage = { type: "toast", text: "", tone: "info" };

describe("Pulse", () => {
  let asked = 0;
  let lost = 0;
  let hidden = false;
  let pulse: Pulse;
  const seconds = (count: number) => vi.advanceTimersByTime(count * 1000);

  beforeEach(() => {
    vi.useFakeTimers();
    [asked, lost, hidden] = [0, 0, false];
    pulse = new Pulse({ ask: () => (asked += 1), lost: () => (lost += 1), hidden: () => hidden });
  });
  afterEach(() => vi.useRealTimers());

  it("asks after a silence and with a message, and gives up once nothing comes for 10 seconds", () => {
    pulse.heard(pong);
    for (let i = 0; i < 20; i += 1) {
      seconds(9);
      pulse.heard(toast);
    }
    expect(asked).toBe(0);
    seconds(10);
    expect(asked).toBe(1);
    pulse.heard(pong);
    pulse.check();
    // What was on its way already is no answer, but it shows the line still carries something.
    seconds(9);
    pulse.heard(toast);
    seconds(9);
    expect([asked, lost]).toEqual([2, 0]);
    seconds(1);
    expect(lost).toBe(1);
    seconds(600);
    expect([asked, lost]).toEqual([2, 1]);
  });

  it("waits longer for a large message, either way, and not for ever", () => {
    pulse.heard(pong);
    pulse.heard({ type: "coming", size: 2_000_000 });
    seconds(49);
    expect(lost).toBe(0);
    pulse.heard(toast);
    pulse.check(1_000_000);
    seconds(29);
    expect(lost).toBe(0);
    seconds(1);
    expect(lost).toBe(1);
  });

  it("leaves a page nobody sees alone, and reads what came during a sleep before it gives up", () => {
    pulse.heard(pong);
    hidden = true;
    seconds(3600);
    expect([asked, lost]).toEqual([0, 0]);
    hidden = false;
    pulse.check();
    seconds(8);
    // Asleep for an hour: the timer that was due fires first, then the answer is read.
    vi.setSystemTime(Date.now() + 3_600_000);
    seconds(1);
    pulse.heard(pong);
    expect([asked, lost]).toEqual([1, 0]);
  });

  it("never asks an older server, which wouldn't answer, but does give up on one it can't reach", () => {
    pulse.heard(toast);
    pulse.check();
    seconds(3600);
    expect([asked, lost]).toEqual([0, 0]);
    pulse.opening(10);
    seconds(10);
    expect(lost).toBe(1);
  });
});
