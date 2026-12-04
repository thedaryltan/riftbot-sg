import { describe, expect, test, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { makeCtx } from '../jobs/helpers.js';
import { addUser, removeUser } from '../../src/db/repos/users.js';
import {
  clearOverride, effectiveLimit, getOverride, liveOverrideUsers, pruneExpiredOverrides, setOverride,
} from '../../src/services/limits.js';
import { runAssistant, createAssistantState } from '../../src/ai/assistant.js';
import { askJudge, createJudgeState } from '../../src/ai/judge.js';
import * as j from '../../src/db/repos/judge.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const hours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3600_000).toISOString();
const ok = { id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok', citations: null }] } as unknown as Anthropic.Beta.Messages.BetaMessage;

describe('limit overrides', () => {
  test('default, custom, unlimited, expiry and clear', () => {
    const { ctx, setNow } = makeCtx();
    const t0 = ctx.now();
    expect(effectiveLimit(ctx, 5, 'ai')).toBe(20);
    expect(effectiveLimit(ctx, 5, 'judge')).toBe(10);

    setOverride(ctx, 5, 'ai', 100, 7);
    expect(effectiveLimit(ctx, 5, 'ai')).toBe(100);
    expect(effectiveLimit(ctx, 5, 'judge')).toBe(10); // per kind
    expect(effectiveLimit(ctx, 6, 'ai')).toBe(20); // per user
    expect(getOverride(ctx, 5, 'ai')!.expiresAt).toBe(hours(t0, 7 * 24));

    setNow(hours(t0, 7 * 24 - 1)); expect(effectiveLimit(ctx, 5, 'ai')).toBe(100);
    setNow(hours(t0, 7 * 24)); expect(effectiveLimit(ctx, 5, 'ai')).toBe(20);
    expect(liveOverrideUsers(ctx).has(5)).toBe(false);
    expect(pruneExpiredOverrides(ctx)).toBe(1);

    setOverride(ctx, 5, 'judge', null, 0); // unlimited, no end date
    setNow(hours(t0, 24 * 365));
    expect(effectiveLimit(ctx, 5, 'judge')).toBeNull();
    expect(pruneExpiredOverrides(ctx)).toBe(0);
    expect(clearOverride(ctx, 5, 'judge')).toBe(true);
    expect(effectiveLimit(ctx, 5, 'judge')).toBe(10);
  });

  test('removing a user removes their overrides', () => {
    const { ctx } = makeCtx();
    addUser(ctx.db, 5, 'Bob');
    setOverride(ctx, 5, 'ai', 50, 0);
    removeUser(ctx.db, 5);
    expect(getOverride(ctx, 5, 'ai')).toBeNull();
  });

  test('the assistant and the judge use the override', async () => {
    const { ctx } = makeCtx();
    ctx.config.anthropicApiKey = 'k';
    ctx.config.aiDailyLimit = 1;
    ctx.config.judgeDailyLimit = 1;
    j.addRuling(ctx.db, 'r', ctx.now());
    const createRunner = vi.fn(async () => ok);
    const ai = (u: number) => runAssistant(ctx, u, 'hi', { createRunner, state: createAssistantState() });
    const judge = (u: number) => askJudge(ctx, u, 'q', { createRunner, state: createJudgeState() });

    await ai(5);
    expect((await ai(5)).status).toBe('limit');
    setOverride(ctx, 5, 'ai', 25, 1);
    expect((await ai(5)).status).toBe('ok');

    await judge(5);
    const r = await judge(5);
    expect(r).toMatchObject({ status: 'limit', reply: expect.stringContaining("today's 1 judge questions") });
    setOverride(ctx, 5, 'judge', null, 0);
    for (let i = 0; i < 3; i++) expect((await judge(5)).status).toBe('ok');

    setOverride(ctx, 6, 'judge', 25, 1);
    await judge(6);
    expect((await ai(6)).status).toBe('ok');
    expect((await ai(6)).status).toBe('limit'); // judge override doesn't lift the assistant limit
  });
});
