import { test, expect } from 'vitest';
import { loadConfig } from '../src/config.js';

test('loadConfig applies defaults and requires token+admin', () => {
  const c = loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '42' });
  expect(c.aiModel).toBe('claude-haiku-5-5'); expect(c.aiEffort).toBe('low'); expect(c.aiDailyLimit).toBe(20);
  expect(c.maxWatches).toBe(25); expect(c.sweepMinutes).toBe(15); expect(c.adminTelegramId).toBe(42);
  expect(c.dataDir).toBe('./data'); expect(c.anthropicApiKey).toBeUndefined();
  expect(() => loadConfig({})).toThrow();
});

test('loadConfig treats blank optionals as unset and coerces numbers', () => {
  const c = loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '42', ANTHROPIC_API_KEY: '', HEALTHCHECK_URL: '', AI_DAILY_LIMIT: '5' });
  expect(c.anthropicApiKey).toBeUndefined(); expect(c.healthcheckUrl).toBeUndefined(); expect(c.aiDailyLimit).toBe(5);
});

test('loadConfig rejects blank or non-positive admin id', () => {
  expect(() => loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '' })).toThrow();
  expect(() => loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '0' })).toThrow();
  expect(() => loadConfig({ TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: 'abc' })).toThrow();
});

test('loadConfig rejects non-numeric or non-positive intervals', () => {
  const base = { TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '42' };
  expect(() => loadConfig({ ...base, SWEEP_MINUTES: '0' })).toThrow();
  expect(() => loadConfig({ ...base, SWEEP_MINUTES: 'abc' })).toThrow();
  expect(() => loadConfig({ ...base, MAX_WATCHES: '-1' })).toThrow();
});

test('loadConfig: Ask a Judge defaults, and JUDGE_MODEL falls back to AI_MODEL', () => {
  const base = { TELEGRAM_BOT_TOKEN: 't', ADMIN_TELEGRAM_ID: '42' };
  const c = loadConfig({ ...base, AI_MODEL: 'claude-opus-5-5', JUDGE_MODEL: '' });
  expect(c.judgeModel).toBe('claude-opus-5-5'); expect(c.judgeEffort).toBe('medium'); expect(c.judgeDailyLimit).toBe(10);
  expect(loadConfig({ ...base, JUDGE_MODEL: 'claude-sonnet-5-5', JUDGE_DAILY_LIMIT: '3' })).toMatchObject({ judgeModel: 'claude-sonnet-5-5', judgeDailyLimit: 3 });
});
