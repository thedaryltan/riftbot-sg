import { describe, test, expect, vi, afterEach } from 'vitest';
import { startScheduler } from '../../src/jobs/scheduler.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

afterEach(() => { vi.useRealTimers(); });

describe('scheduler', () => {
  test('runs each job once at startup, then on its interval', async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => {});
    const stop = startScheduler([{ name: 'a', everyMs: 1000, run }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(run).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(4);
  });

  test('scheduler skips overlapping run', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    let running = 0, maxRunning = 0;
    const run = vi.fn(async () => {
      running++; maxRunning = Math.max(maxRunning, running);
      await new Promise<void>((r) => { release = r; });
      running--;
    });
    const stop = startScheduler([{ name: 'slow', everyMs: 1000, run }]);
    await vi.advanceTimersByTimeAsync(3500); // ticks at 1s, 2s, 3s arrive while the startup run is still going
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(maxRunning).toBe(1);
    release();
    stop();
  });

  test('stop() resolves only after in-flight runs finish', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const run = vi.fn(() => new Promise<void>((r) => { release = r; }));
    const stop = startScheduler([{ name: 'slow', everyMs: 1000, run }]);
    await vi.advanceTimersByTimeAsync(0);
    let done = false;
    void stop().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  test('a throwing job keeps being scheduled', async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => { throw new Error('x'); });
    const stop = startScheduler([{ name: 'bad', everyMs: 1000, run }]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(run).toHaveBeenCalledTimes(3);
    stop();
  });
});
