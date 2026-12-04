import { z } from 'zod';

const blankToUndefined = (v: unknown) => (v === '' ? undefined : v);
const optStr = z.preprocess(blankToUndefined, z.string().optional());
const num = (def: number) => z.preprocess(blankToUndefined, z.coerce.number().int().positive().default(def));

const schema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  ADMIN_TELEGRAM_ID: z.preprocess(blankToUndefined, z.coerce.number().int().positive()),
  ANTHROPIC_API_KEY: optStr,
  AI_MODEL: z.preprocess(blankToUndefined, z.string().default('claude-haiku-5-5')),
  AI_EFFORT: z.preprocess(blankToUndefined, z.string().default('low')),
  AI_DAILY_LIMIT: num(20),
  JUDGE_MODEL: optStr,
  JUDGE_EFFORT: z.preprocess(blankToUndefined, z.string().default('medium')),
  JUDGE_DAILY_LIMIT: num(10),
  HEALTHCHECK_URL: optStr,
  DATA_DIR: z.preprocess(blankToUndefined, z.string().default('./data')),
  SWEEP_MINUTES: num(15),
  WATCH_CHECK_MINUTES: num(2),
  DETAIL_NEAR_HOURS: num(6),
  DETAIL_FAR_HOURS: num(24),
  LIVE_DETAIL_FRESH_MINUTES: num(5),
  MAX_WATCHES: num(25),
});

export interface Config {
  telegramToken: string;
  adminTelegramId: number;
  anthropicApiKey?: string;
  aiModel: string;
  aiEffort: string;
  aiDailyLimit: number;
  /** Ask a Judge model; defaults to `aiModel`. */
  judgeModel: string;
  judgeEffort: string;
  judgeDailyLimit: number;
  healthcheckUrl?: string;
  dataDir: string;
  sweepMinutes: number;
  watchCheckMinutes: number;
  detailNearHours: number;
  detailFarHours: number;
  liveDetailFreshMinutes: number;
  maxWatches: number;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const e = schema.parse(env);
  return {
    telegramToken: e.TELEGRAM_BOT_TOKEN,
    adminTelegramId: e.ADMIN_TELEGRAM_ID,
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    aiModel: e.AI_MODEL,
    aiEffort: e.AI_EFFORT,
    aiDailyLimit: e.AI_DAILY_LIMIT,
    judgeModel: e.JUDGE_MODEL ?? e.AI_MODEL,
    judgeEffort: e.JUDGE_EFFORT,
    judgeDailyLimit: e.JUDGE_DAILY_LIMIT,
    healthcheckUrl: e.HEALTHCHECK_URL,
    dataDir: e.DATA_DIR,
    sweepMinutes: e.SWEEP_MINUTES,
    watchCheckMinutes: e.WATCH_CHECK_MINUTES,
    detailNearHours: e.DETAIL_NEAR_HOURS,
    detailFarHours: e.DETAIL_FAR_HOURS,
    liveDetailFreshMinutes: e.LIVE_DETAIL_FRESH_MINUTES,
    maxWatches: e.MAX_WATCHES,
  };
}
