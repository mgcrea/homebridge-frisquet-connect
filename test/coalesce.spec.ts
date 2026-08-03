import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZoneOrder } from "../src/api/orders.js";
import { WriteCoalescer } from "../src/util/coalesce.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const makeCoalescer = (delayMs = 400) => {
  const sent: ZoneOrder[] = [];
  const errors: unknown[] = [];
  const send = vi.fn<(order: ZoneOrder) => Promise<void>>(async (order) => void sent.push(order));
  const coalescer = new WriteCoalescer<ZoneOrder>(
    delayMs,
    send,
    (error) => void errors.push(error),
  );
  return { coalescer, sent, errors, send };
};

describe("WriteCoalescer", () => {
  it("merges a burst into one order", async () => {
    // A HomeKit scene setting mode and temperature arrives as two writes
    // milliseconds apart; sending one order each is slow and invites a 429.
    const { coalescer, sent } = makeCoalescer();

    coalescer.submit({ selector: 6 });
    coalescer.submit({ comfortSetpoint: 205 });
    await vi.runAllTimersAsync();

    expect(sent).toEqual([{ selector: 6, comfortSetpoint: 205 }]);
  });

  it("lets the last value for a field win", async () => {
    const { coalescer, sent } = makeCoalescer();

    coalescer.submit({ comfortSetpoint: 190 });
    coalescer.submit({ comfortSetpoint: 195 });
    coalescer.submit({ comfortSetpoint: 205 });
    await vi.runAllTimersAsync();

    expect(sent).toEqual([{ comfortSetpoint: 205 }]);
  });

  it("restarts the window on each write, so a slow drag flushes once", async () => {
    const { coalescer, send } = makeCoalescer(400);

    coalescer.submit({ comfortSetpoint: 190 });
    await vi.advanceTimersByTimeAsync(300);
    coalescer.submit({ comfortSetpoint: 195 });
    await vi.advanceTimersByTimeAsync(300);
    expect(send).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when nothing was submitted", async () => {
    const { coalescer, send } = makeCoalescer();
    await coalescer.flush();
    await vi.runAllTimersAsync();
    expect(send).not.toHaveBeenCalled();
  });

  it("flushes on demand without waiting for the timer", async () => {
    const { coalescer, sent } = makeCoalescer(10_000);
    coalescer.submit({ selector: 5 });
    await coalescer.flush();
    expect(sent).toEqual([{ selector: 5 }]);
  });

  it("keeps two flushes in order", async () => {
    // The boiler applies orders in arrival order with no revision check, so a
    // race here would leave the zone on the older value.
    const order: string[] = [];
    const send = vi.fn<(patch: ZoneOrder) => Promise<void>>(async (patch) => {
      order.push(`start:${patch.comfortSetpoint}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      order.push(`end:${patch.comfortSetpoint}`);
    });
    const coalescer = new WriteCoalescer<ZoneOrder>(0, send, () => undefined);

    coalescer.submit({ comfortSetpoint: 190 });
    const first = coalescer.flush();
    coalescer.submit({ comfortSetpoint: 205 });
    const second = coalescer.flush();

    await vi.runAllTimersAsync();
    await Promise.all([first, second]);

    expect(order).toEqual(["start:190", "end:190", "start:205", "end:205"]);
  });

  it("routes a failure to onError instead of throwing at the caller", async () => {
    // An onSet handler that rejects makes HomeKit show the accessory as
    // unresponsive; logging and moving on is the better failure mode.
    const failing = vi.fn<() => Promise<void>>(async () => {
      throw new Error("boiler said no");
    });
    const errors: unknown[] = [];
    const coalescer = new WriteCoalescer<ZoneOrder>(0, failing, (error) => void errors.push(error));

    coalescer.submit({ selector: 6 });
    await vi.runAllTimersAsync();

    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("boiler said no");
  });

  it("stays usable after a failure", async () => {
    const send = vi
      .fn<(patch: ZoneOrder) => Promise<void>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);
    const coalescer = new WriteCoalescer<ZoneOrder>(0, send, () => undefined);

    coalescer.submit({ selector: 6 });
    await vi.runAllTimersAsync();
    coalescer.submit({ selector: 5 });
    await vi.runAllTimersAsync();

    expect(send).toHaveBeenCalledTimes(2);
  });

  it("drops pending work on dispose", async () => {
    const { coalescer, send } = makeCoalescer();
    coalescer.submit({ selector: 6 });
    coalescer.dispose();
    await vi.runAllTimersAsync();
    expect(send).not.toHaveBeenCalled();
  });
});
