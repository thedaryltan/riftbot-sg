import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runBackup } from '../src/backup.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'riftbot-backup-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('runBackup writes a dated backup under DATA_DIR/backups and returns its path', async () => {
  const path = await runBackup({ TELEGRAM_BOT_TOKEN: 'x', ADMIN_TELEGRAM_ID: '1', DATA_DIR: dir }, '2026-12-02T10:00:00.000Z');
  expect(path).toBe(join(dir, 'backups', 'riftbot-20261202.db'));
  expect(existsSync(path)).toBe(true);
});
