import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VoiceIdleMonitor } from "./voiceIdleMonitor";

function createLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

describe("VoiceIdleMonitor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createMonitor(initialListeners: number | null) {
    let listeners = initialListeners;
    const onIdle = vi.fn().mockResolvedValue(undefined);
    const monitor = new VoiceIdleMonitor({
      guildId: "guild-1",
      idleMs: 1_000,
      countListeners: () => listeners,
      onIdle,
      log: createLog() as any,
    });
    return { monitor, onIdle, setListeners: (value: number | null) => { listeners = value; } };
  }

  it("leaves once the channel has stayed empty for the idle period", () => {
    const { monitor, onIdle } = createMonitor(0);

    monitor.evaluate();
    expect(monitor.counting).toBe(true);
    vi.advanceTimersByTime(999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(monitor.counting).toBe(false);
  });

  it("cancels the countdown when someone comes back", () => {
    const { monitor, onIdle, setListeners } = createMonitor(0);

    monitor.evaluate();
    setListeners(1);
    monitor.evaluate();
    vi.advanceTimersByTime(5_000);

    expect(onIdle).not.toHaveBeenCalled();
    expect(monitor.counting).toBe(false);
  });

  it("stays when someone rejoins in the same tick as the deadline", () => {
    const { monitor, onIdle, setListeners } = createMonitor(0);

    monitor.evaluate();
    setListeners(1); // joined, but no voice update has been evaluated yet
    vi.advanceTimersByTime(1_000);

    expect(onIdle).not.toHaveBeenCalled();
  });

  it("never starts counting when the listener count is unknown", () => {
    const { monitor, onIdle } = createMonitor(null);

    monitor.evaluate();
    vi.advanceTimersByTime(5_000);

    expect(monitor.counting).toBe(false);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it("does not restart the countdown on repeated empty evaluations", () => {
    const { monitor, onIdle } = createMonitor(0);

    monitor.evaluate();
    vi.advanceTimersByTime(600);
    monitor.evaluate();
    vi.advanceTimersByTime(400);

    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});
