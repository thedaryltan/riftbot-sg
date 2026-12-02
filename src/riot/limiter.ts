export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Serial task runner guaranteeing at least `minGapMs` between task starts. */
export class RateLimiter {
  private tail: Promise<unknown> = Promise.resolve();
  private lastStart: number | null = null;

  constructor(
    private readonly minGapMs = 1000,
    private readonly now: () => number = Date.now,
    private readonly sleep: Sleep = realSleep,
  ) {}

  schedule<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.lastStart !== null) {
        const wait = this.lastStart + this.minGapMs - this.now();
        if (wait > 0) await this.sleep(wait);
      }
      this.lastStart = this.now();
      return fn();
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }
}
