import { describe, expect, test, vi } from 'vitest';
import { makeCtx } from '../jobs/helpers.js';
import * as j from '../../src/db/repos/judge.js';
import { GALLERY_TITLE, cardSyncDue, lastCardSync, syncCards } from '../../src/services/cards.js';
import { runCardSync } from '../../src/jobs/cards.js';
import { galleryPage } from './galleryPage.js';

vi.mock('../../src/log.js', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const day = (iso: string, d: number) => new Date(Date.parse(iso) + d * 24 * 3600_000).toISOString();

describe('card sync', () => {
  test('stores one card section per name as the official gallery document, replacing it on resync', async () => {
    const { ctx } = makeCtx();
    const fetch = vi.fn(async () => galleryPage(150));
    const r = await syncCards(ctx, fetch);
    expect(r).toMatchObject({ ok: true, printings: 300, cards: 150, tokens: 0 });
    expect(fetch).toHaveBeenCalledWith('https://playriftbound.com/en-us/card-gallery/');
    expect(j.listDocs(ctx.db)).toMatchObject([{ title: GALLERY_TITLE, kind: 'cards', sections: 150 }]);
    expect(j.cardsByName(ctx.db, 'Card 7', 1)[0]!.body).toContain('Ability number 7.');
    await syncCards(ctx, async () => galleryPage(160));
    expect(j.listDocs(ctx.db)).toMatchObject([{ sections: 160 }]);
  });

  test('a broken or shrunken page keeps the previous cards', async () => {
    const { ctx } = makeCtx();
    await syncCards(ctx, async () => galleryPage(300));
    expect(await syncCards(ctx, async () => galleryPage(120))).toMatchObject({ ok: false, error: expect.stringContaining('expected at least 150') });
    expect(await syncCards(ctx, async () => { throw new Error('HTTP 503'); })).toMatchObject({ ok: false, error: 'HTTP 503' });
    expect(await syncCards(ctx, async () => '<html>maintenance</html>')).toMatchObject({ ok: false });
    expect(j.listDocs(ctx.db)).toMatchObject([{ sections: 300 }]);
    expect(lastCardSync(ctx)).toMatchObject({ ok: false });
  });

  test('due: never synced; weekly after a good sync; a failure retries after a day', async () => {
    const { ctx, setNow } = makeCtx();
    const t0 = ctx.now();
    expect(cardSyncDue(ctx)).toBe(true);
    await syncCards(ctx, async () => galleryPage(150));
    expect(cardSyncDue(ctx)).toBe(false);
    setNow(day(t0, 6)); expect(cardSyncDue(ctx)).toBe(false);
    setNow(day(t0, 7)); expect(cardSyncDue(ctx)).toBe(true);
    await syncCards(ctx, async () => { throw new Error('down'); });
    setNow(day(t0, 7.5)); expect(cardSyncDue(ctx)).toBe(false);
    setNow(day(t0, 8)); expect(cardSyncDue(ctx)).toBe(true);
  });

  test('job: syncs when due, alerts the admin on failure and on recovery', async () => {
    const { ctx, setNow } = makeCtx();
    const sink = { admin: vi.fn(async () => {}), adminRecovered: vi.fn(async () => {}) };
    await runCardSync(ctx, sink, async () => { throw new Error('down'); });
    expect(sink.admin).toHaveBeenCalledWith('cards', expect.stringContaining('Card gallery sync failed: down'));
    const fetch = vi.fn(async () => galleryPage(150));
    await runCardSync(ctx, sink, fetch); // not due yet (failure retried after a day)
    expect(fetch).not.toHaveBeenCalled();
    setNow(day(ctx.now(), 1));
    await runCardSync(ctx, sink, fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sink.adminRecovered).toHaveBeenCalledWith('cards');
  });
});
