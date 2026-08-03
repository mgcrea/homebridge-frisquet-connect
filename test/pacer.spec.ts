import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestPacer } from "../src/api/pacer.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("RequestPacer", () => {
  it("runs tasks in submission order", async () => {
    const pacer = new RequestPacer(0);
    const order: number[] = [];

    const all = Promise.all([1, 2, 3].map((n) => pacer.run(async () => void order.push(n))));
    await vi.runAllTimersAsync();
    await all;

    expect(order).toEqual([1, 2, 3]);
  });

  it("never lets two tasks overlap", async () => {
    const pacer = new RequestPacer(0);
    let active = 0;
    let peak = 0;

    const task = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
    };

    const all = Promise.all([pacer.run(task), pacer.run(task), pacer.run(task)]);
    await vi.runAllTimersAsync();
    await all;

    expect(peak).toBe(1);
  });

  it("enforces the minimum gap between starts", async () => {
    const pacer = new RequestPacer(500);
    const starts: number[] = [];

    const all = Promise.all([
      pacer.run(async () => void starts.push(Date.now())),
      pacer.run(async () => void starts.push(Date.now())),
    ]);
    await vi.runAllTimersAsync();
    await all;

    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(500);
  });

  it("measures the gap start-to-start, so a slow request earns no free pass", async () => {
    const pacer = new RequestPacer(500);
    const starts: number[] = [];

    const slow = async () => {
      starts.push(Date.now());
      await new Promise((resolve) => setTimeout(resolve, 2000));
    };

    const all = Promise.all([pacer.run(slow), pacer.run(async () => void starts.push(Date.now()))]);
    await vi.runAllTimersAsync();
    await all;

    // The second request waits on the first finishing, not on another 500 ms.
    expect(starts[1]! - starts[0]!).toBe(2000);
  });

  it("keeps the queue alive after a task rejects", async () => {
    // One failure must not wedge every later request behind a rejected promise.
    const pacer = new RequestPacer(0);
    const failing = pacer.run(async () => {
      throw new Error("boom");
    });
    // Observe the rejection from the first tick: attaching a handler only after
    // the clock is advanced lets Node see it as momentarily unhandled and fail
    // the whole run.
    const observed = failing.catch((error: unknown) => error);
    const following = pacer.run(async () => "ok");

    await vi.runAllTimersAsync();

    expect(await observed).toMatchObject({ message: "boom" });
    await expect(following).resolves.toBe("ok");
  });

  it("returns each task's own value", async () => {
    const pacer = new RequestPacer(0);
    const result = pacer.run(async () => 42);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBe(42);
  });
});
