import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db/db.js';
import { backupDb } from './jobs/cleanup.js';

/** Writes today's backup (and prunes old ones) using the same function as the nightly job. Returns the file path. */
export async function runBackup(env: NodeJS.ProcessEnv, nowIso = new Date().toISOString()): Promise<string> {
  const config = loadConfig(env);
  const db = openDb(join(config.dataDir, 'riftbot.db'));
  try {
    return await backupDb(db, join(config.dataDir, 'backups'), nowIso);
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runBackup(process.env).then(
    (path) => console.log(`Backup written: ${path}`),
    (e) => {
      console.error(`Backup failed: ${(e as Error).message}`);
      process.exit(1);
    },
  );
}
