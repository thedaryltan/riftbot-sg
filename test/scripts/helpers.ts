import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..', '..');

export const TOKEN = `123456789:${'A'.repeat(35)}`;
export const USERNAME = 'riftbot_test_bot';

const DOCKER_STUB = `#!/bin/bash
echo "docker $*" >> "$STUB_LOG"
case "$1 $2" in
  "compose version"|"info "*) [ -e "\${STUB_DOCKER_BROKEN:-/nonexistent}" ] && exit 1; exit 0 ;;
esac
case "$1" in
  info) [ -e "\${STUB_DOCKER_BROKEN:-/nonexistent}" ] && exit 1; exit 0 ;;
  inspect) echo "\${STUB_HEALTH:-healthy}"; exit 0 ;;
esac
if [ "$1" = compose ]; then
  case "$*" in
    *"ps -q"*) echo cid123 ;;
    *logs*)
      echo '{"level":30,"username":"${USERNAME}","msg":"bot started"}'
      # exec so the stub itself dies of SIGPIPE (141) if the reader exits early, like a real docker would
      if [ -n "$STUB_LOG_FLOOD" ] && [[ "$*" == *"--tail 50"* ]]; then exec seq 1 200000; fi ;;
  esac
fi
exit 0
`;

const CURL_STUB = `#!/bin/bash
echo "curl $*" >> "$STUB_LOG"
out=""
prev=""
for a in "$@"; do
  [ "$prev" = "-o" ] && out="$a"
  prev="$a"
done
case "$*" in
  *"--config -"*) cat >> "$STUB_CURL_STDIN" ;;
esac
if [ -n "$out" ]; then
  echo 'rm -f "$STUB_DOCKER_BROKEN"' > "$out"
  exit 0
fi
if [ -n "$STUB_GETME_FAIL" ]; then echo '{"ok":false,"error_code":401}'; exit 0; fi
echo '{"ok":true,"result":{"id":1,"is_bot":true,"username":"${USERNAME}"}}'
`;

const SUDO_STUB = `#!/bin/bash
echo "sudo $*" >> "$STUB_LOG"
exec "$@"
`;

export interface Sandbox {
  dir: string;
  root: string;
  log: string;
  curlStdin: string;
  run(script: string, args?: string[], opts?: { env?: Record<string, string>; input?: string; cwd?: string }): { code: number; out: string; err: string };
  env(): string;
  calls(): string;
  cleanup(): void;
}

export function makeSandbox(): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), 'riftbot-scripts-'));
  const root = join(dir, 'repo');
  mkdirSync(root);
  cpSync(join(REPO, 'scripts'), join(root, 'scripts'), { recursive: true, filter: (s) => !s.endsWith('record-fixtures.ts') });
  cpSync(join(REPO, '.env.example'), join(root, '.env.example'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, body] of [['docker', DOCKER_STUB], ['curl', CURL_STUB], ['sudo', SUDO_STUB]] as const) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(dir, 'os-release'), 'ID=ubuntu\nVERSION_ID="24.04"\n');
  const log = join(dir, 'calls.log');
  const curlStdin = join(dir, 'curl-stdin.log');
  writeFileSync(log, '');
  writeFileSync(curlStdin, '');
  return {
    dir, root, log, curlStdin,
    run(script, args = [], opts = {}) {
      const r = spawnSync('bash', [join(root, 'scripts', script), ...args], {
        cwd: opts.cwd ?? root,
        input: opts.input ?? '',
        encoding: 'utf8',
        timeout: 30_000,
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: dir,
          OS_RELEASE_FILE: join(dir, 'os-release'),
          STUB_LOG: log,
          STUB_CURL_STDIN: curlStdin,
          HEALTH_POLL_SECONDS: '0',
          ...opts.env,
        },
      });
      return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
    },
    env: () => (existsSync(join(root, '.env')) ? readFileSync(join(root, '.env'), 'utf8') : ''),
    calls: () => readFileSync(log, 'utf8'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
