import { log } from '../log.js';

export interface Job { name: string; everyMs: number; run: () => Promise<void> }

/**
 * Runs each job once now, then every `everyMs`. A tick is skipped while the job's previous run is
 * still going, so a job never overlaps itself. Errors are logged. Returns a stop function whose
 * promise resolves once every in-flight run has finished.
 */
export function startScheduler(jobs: Job[]): () => Promise<void> {
  let stopped = false;
  const timers: ReturnType<typeof setInterval>[] = [];
  const inflight = new Set<Promise<void>>();
  for (const job of jobs) {
    let running = false;
    const tick = async () => {
      if (stopped) return;
      if (running) {
        log.warn({ job: job.name }, 'previous run still going; tick skipped');
        return;
      }
      running = true;
      try {
        await job.run();
      } catch (e) {
        log.error({ job: job.name, err: (e as Error).message }, 'job failed');
      } finally {
        running = false;
      }
    };
    const launch = () => {
      const p = tick().finally(() => inflight.delete(p));
      inflight.add(p);
    };
    launch();
    timers.push(setInterval(launch, job.everyMs));
  }
  return () => {
    stopped = true;
    for (const t of timers) clearInterval(t);
    return Promise.allSettled([...inflight]).then(() => undefined);
  };
}
