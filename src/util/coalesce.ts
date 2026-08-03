/**
 * Buffers control changes and flushes them as a single request.
 *
 * HomeKit writes one characteristic at a time: changing mode and temperature
 * together arrives as two separate `set` handlers milliseconds apart, and a
 * scene can fire several. One order each is slow and invites a 429, while the
 * orders endpoint accepts every key in one array — so merge.
 *
 * Generic over the patch type so the domain and its tests share one
 * implementation; the plugin instantiates it as `WriteCoalescer<ZoneOrder>`.
 */
export class WriteCoalescer<TPatch extends object> {
  #pending: Partial<TPatch> = {};
  #timer: NodeJS.Timeout | undefined;
  #flush: Promise<void> | undefined;

  constructor(
    private readonly delayMs: number,
    private readonly send: (patch: TPatch) => Promise<void>,
    private readonly onError: (error: unknown) => void,
  ) {}

  /**
   * Queue a change. Later values for the same field win, which is what a user
   * dragging a slider expects.
   */
  submit(patch: Partial<TPatch>): void {
    this.#pending = { ...this.#pending, ...patch };

    // Restart the window so a burst flushes once, after it settles.
    if (this.#timer) {
      clearTimeout(this.#timer);
    }
    this.#timer = setTimeout(() => {
      void this.flush();
    }, this.delayMs);
  }

  /** Send whatever is buffered now, without waiting for the timer. */
  async flush(): Promise<void> {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }

    const patch = this.#pending;
    this.#pending = {};
    if (Object.keys(patch).length === 0) {
      return this.#flush ?? Promise.resolve();
    }

    // Chain onto any in-flight send so two flushes can't race and land out of
    // order — the boiler applies orders in arrival order with no revision check.
    const previous = this.#flush ?? Promise.resolve();
    this.#flush = previous
      .catch(() => undefined)
      .then(() => this.send(patch as TPatch))
      .catch((error: unknown) => {
        this.onError(error);
      });
    return this.#flush;
  }

  dispose(): void {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    this.#pending = {};
  }
}
