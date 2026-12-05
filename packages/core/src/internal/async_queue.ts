type PendingNext<T> = {
  resolve: (result: IteratorResult<T>) => void;
  reject: (reason: unknown) => void;
};

const NO_ERROR = Symbol("NO_ERROR");

export interface AsyncQueueOptions {
  /** Maximum number of queued values. Omit it to leave the queue unbounded. */
  maxSize?: number;
}

export class AsyncQueue<T> implements AsyncIterable<T> {
  // Queued values are stored as the results `next()` hands out, so an `undefined` value is still a queued result.
  // A head cursor keeps dequeue O(1) instead of O(n) `Array.shift()` under bursts.
  private values: (IteratorYieldResult<T> | undefined)[] = [];
  private valueHead = 0;
  private readonly waiting = new Set<PendingNext<T>>();
  // Producers parked by `waitForRoom`. The only caller has a single producer, so this is never long.
  private readonly roomWaiters: (() => void)[] = [];
  private readonly maxSize: number | undefined;
  private done = false;
  private error: unknown = NO_ERROR;
  private iteratorClaimed = false;

  constructor(options: AsyncQueueOptions = {}) {
    this.maxSize = options.maxSize;
  }

  push(value: T): void {
    if (this.done) {
      return;
    }

    const waiting = this.waiting.values().next().value;
    if (waiting !== undefined) {
      this.waiting.delete(waiting);
      waiting.resolve({ done: false, value });
      return;
    }

    if (
      this.maxSize !== undefined &&
      this.values.length - this.valueHead >= this.maxSize
    ) {
      throw new Error("AsyncQueue overflow");
    }

    this.values.push({ done: false, value });
  }

  /**
   * Resolves once `push` has room again or the queue has ended. `undefined` means there is room now,
   * so a producer can keep pushing synchronously and only awaits when the queue is full.
   */
  waitForRoom(): Promise<void> | undefined {
    if (
      this.done ||
      this.maxSize === undefined ||
      this.values.length - this.valueHead < this.maxSize
    ) {
      return undefined;
    }
    return new Promise<void>((resolve) => {
      this.roomWaiters.push(resolve);
    });
  }

  /** Drops the values nobody has taken yet. */
  discard(): void {
    this.values.length = 0;
    this.valueHead = 0;
  }

  close(): void {
    if (this.done) {
      return;
    }

    this.done = true;
    this.releaseRoom();
    for (const waiter of this.waiting) {
      waiter.resolve({ done: true, value: undefined });
    }
    this.waiting.clear();
  }

  /** Values already queued are still delivered; every pull after them rejects with `error`. */
  fail(error: unknown): void {
    if (this.done) {
      return;
    }

    this.done = true;
    this.error = error;
    this.releaseRoom();
    for (const waiter of this.waiting) {
      waiter.reject(error);
    }
    this.waiting.clear();
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.iteratorClaimed) {
      throw new TypeError("AsyncQueue supports one consumer");
    }
    this.iteratorClaimed = true;

    return {
      next: () => {
        const queued = this.values[this.valueHead];
        if (queued !== undefined) {
          this.values[this.valueHead] = undefined;
          this.valueHead += 1;
          if (this.valueHead === this.values.length) {
            this.values.length = 0;
            this.valueHead = 0;
          } else if (
            this.valueHead >= 64 &&
            this.valueHead * 2 >= this.values.length
          ) {
            this.values = this.values.slice(this.valueHead);
            this.valueHead = 0;
          }
          this.releaseRoom();
          return Promise.resolve(queued);
        }

        if (this.error !== NO_ERROR) {
          return Promise.reject(this.error);
        }

        if (this.done) {
          return Promise.resolve({ done: true, value: undefined });
        }

        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.waiting.add({ resolve, reject });
        });
      },
    };
  }

  private releaseRoom(): void {
    if (this.roomWaiters.length === 0) {
      return;
    }
    for (const resolve of this.roomWaiters.splice(0)) {
      resolve();
    }
  }
}
