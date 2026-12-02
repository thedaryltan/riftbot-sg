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
