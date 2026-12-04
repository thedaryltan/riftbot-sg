import { spawnSync } from 'node:child_process';
import { symlinkSync, chmodSync, readFileSync, statSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeSandbox, TOKEN, USERNAME, type Sandbox } from './helpers.js';

let sb: Sandbox;
beforeEach(() => { sb = makeSandbox(); });
afterEach(() => sb.cleanup());

const BASE = { TELEGRAM_BOT_TOKEN: TOKEN, ADMIN_TELEGRAM_ID: '42' };
const ALL_KEYS = ['TELEGRAM_BOT_TOKEN', 'ADMIN_TELEGRAM_ID', 'ANTHROPIC_API_KEY', 'AI_MODEL', 'AI_DAILY_LIMIT', 'HEALTHCHECK_URL', 'AI_EFFORT', 'LOG_LEVEL', 'DATA_DIR', 'SWEEP_MINUTES', 'MAX_WATCHES'];
const mode = (p: string) => statSync(p).mode & 0o777;

describe('setup.sh', () => {
  it('--non-interactive --dry-run writes .env with 600 perms and all keys', () => {
    const r = sb.run('setup.sh', ['--non-interactive', '--dry-run'], { env: { ...BASE, ANTHROPIC_API_KEY: 'sk-ant-secretsecretsecret1234' } });
    expect(r.code, r.err + r.out).toBe(0);
    const env = sb.env();
    for (const k of ALL_KEYS) expect(env).toMatch(new RegExp(`^${k}=`, 'm'));
    expect(env).toContain(`TELEGRAM_BOT_TOKEN=${TOKEN}`);
    expect(env).toContain('AI_MODEL=claude-haiku-5-5');
    expect(env).toContain('AI_DAILY_LIMIT=20');
    expect(mode(join(sb.root, '.env'))).toBe(0o600);
    expect(existsSync(join(sb.root, 'data', 'backups'))).toBe(true);
    // no secrets printed, no docker run, no getMe
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(r.out + r.err).not.toContain('secretsecret');
    expect(sb.calls()).not.toMatch(/^docker /m);
    expect(sb.calls()).not.toMatch(/getMe/);
    expect(r.out).toContain('docker compose up -d --build');
  });

  it('--non-interactive fails listing missing TELEGRAM_BOT_TOKEN and ADMIN_TELEGRAM_ID', () => {
    const r = sb.run('setup.sh', ['--non-interactive', '--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('TELEGRAM_BOT_TOKEN');
    expect(r.err).toContain('ADMIN_TELEGRAM_ID');
    expect(sb.env()).toBe('');
  });

  it('re-running keeps existing values and only changes provided ones', () => {
    sb.run('setup.sh', ['--non-interactive', '--dry-run'], { env: { ...BASE, HEALTHCHECK_URL: 'https://hc-ping.com/abc' } });
    const first = sb.env();
    writeFileSync(join(sb.root, '.env'), `# my note\nCUSTOM=keep me # x\n${first}`);
    chmodSync(join(sb.root, '.env'), 0o600);
    const r = sb.run('setup.sh', ['--non-interactive', '--dry-run'], { env: { AI_MODEL: 'claude-opus-5-5' } });
    expect(r.code, r.err).toBe(0);
    const env = sb.env();
    expect(env).toContain('# my note\nCUSTOM=keep me # x\n');
    expect(env).toContain(`TELEGRAM_BOT_TOKEN=${TOKEN}`);
    expect(env).toContain('ADMIN_TELEGRAM_ID=42');
    expect(env).toContain('HEALTHCHECK_URL=https://hc-ping.com/abc');
    expect(env).toContain('AI_MODEL=claude-opus-5-5');
    expect(env.match(/^AI_MODEL=/gm)).toHaveLength(1);
    expect(mode(join(sb.root, '.env'))).toBe(0o600);
  });

  it('invalid token format is rejected', () => {
    const r = sb.run('setup.sh', ['--non-interactive', '--dry-run'], { env: { ...BASE, TELEGRAM_BOT_TOKEN: 'not-a-token' } });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/TELEGRAM_BOT_TOKEN/);
    expect(r.err).not.toContain('not-a-token');
    expect(sb.env()).not.toContain('not-a-token');
  });

  it('interactive: re-prompts on a bad token, then walks all prompts and writes .env', () => {
    const input = ['bad', TOKEN, 'abc', '42', 'sk-ant-abcdefghijklmnopqrstuv', '', '', ''].join('\n') + '\n';
    const r = sb.run('setup.sh', ['--dry-run'], { input });
    expect(r.code, r.err).toBe(0);
    const env = sb.env();
    expect(env).toContain(`TELEGRAM_BOT_TOKEN=${TOKEN}`);
    expect(env).toContain('ADMIN_TELEGRAM_ID=42');
    expect(env).toContain('ANTHROPIC_API_KEY=sk-ant-abcdefghijklmnopqrstuv');
    expect(env).toContain('AI_MODEL=claude-haiku-5-5');
    expect(env).toContain('AI_DAILY_LIMIT=20');
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(r.out + r.err).not.toContain('abcdefghijklmnopqrstuv');
  });

  it('interactive: secret default is masked and Enter keeps it', () => {
    sb.run('setup.sh', ['--non-interactive', '--dry-run'], { env: BASE });
    const r = sb.run('setup.sh', ['--dry-run'], { input: '\n\n\n\n\n\n' });
    expect(r.code, r.err).toBe(0);
    expect(r.err + r.out).toContain('••••AAAA');
    expect(r.err + r.out).not.toContain(TOKEN);
    expect(sb.env()).toContain(`TELEGRAM_BOT_TOKEN=${TOKEN}`);
  });

  it('full run: token goes to curl on stdin only, compose up runs, health is polled, username shown', () => {
    const r = sb.run('setup.sh', ['--non-interactive'], { env: BASE });
    expect(r.code, r.err + r.out).toBe(0);
    const calls = sb.calls();
    expect(calls).toContain('docker compose up -d --build');
    expect(calls).toContain('docker inspect --format {{.State.Health.Status}} cid123');
    expect(calls).toContain('docker compose logs --tail 20');
    expect(calls).not.toContain(TOKEN);
    expect(readFileSync(sb.curlStdin, 'utf8')).toContain(`/bot${TOKEN}/getMe`);
    expect(r.out + r.err).not.toContain(TOKEN);
    expect(r.out).toContain(`✅ riftbot is running — open https://t.me/${USERNAME} and send /start`);
  });

  it('full run: Telegram rejecting the token stops before docker', () => {
    const r = sb.run('setup.sh', ['--non-interactive'], { env: { ...BASE, STUB_GETME_FAIL: '1' } });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/Telegram/);
    expect(sb.calls()).not.toContain('compose up');
  });

  it('full run: readiness via the log line survives a flood of later log output (no SIGPIPE)', () => {
    for (let i = 0; i < 20; i++) {
      const r = sb.run('setup.sh', ['--non-interactive'], { env: { ...BASE, STUB_HEALTH: 'starting', STUB_LOG_FLOOD: '1' } });
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('riftbot is running');
    }
  });

  it('full run: unhealthy container fails the setup', () => {
    const r = sb.run('setup.sh', ['--non-interactive'], { env: { ...BASE, STUB_HEALTH: 'unhealthy' } });
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).not.toContain('riftbot is running');
  });

  it('installs docker with --yes when it is missing (Ubuntu)', () => {
    const broken = join(sb.dir, 'broken');
    writeFileSync(broken, '');
    const r = sb.run('setup.sh', ['--non-interactive', '--yes'], { env: { ...BASE, STUB_DOCKER_BROKEN: broken } });
    expect(r.code, r.err + r.out).toBe(0);
    expect(sb.calls()).toContain('curl -fsSL https://get.docker.com');
    expect(existsSync(broken)).toBe(false);
  });

  it('refuses to install docker non-interactively without --yes', () => {
    const broken = join(sb.dir, 'broken');
    writeFileSync(broken, '');
    const r = sb.run('setup.sh', ['--non-interactive'], { env: { ...BASE, STUB_DOCKER_BROKEN: broken } });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/--yes/);
  });

  it('rejects an unsupported OS outside dry-run', () => {
    writeFileSync(join(sb.dir, 'os-release'), 'ID=arch\n');
    const r = sb.run('setup.sh', ['--non-interactive'], { env: BASE });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/unsupported/i);
  });
});

function bash(sb: Sandbox, script: string, env: Record<string, string> = {}) {
  const r = spawnSync('bash', ['-c', `set -euo pipefail; source "${join(sb.root, 'scripts/lib/env.sh')}"; ${script}`], { encoding: 'utf8', cwd: sb.dir, env: { PATH: process.env.PATH ?? '', ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('env.sh', () => {
  it('env_set handles values containing = and quotes, and leaves other lines alone', () => {
    const f = join(sb.dir, 't.env');
    writeFileSync(f, '# c\nA=1\nB=old\nC=3\n');
    const values = ['a=b=c', `it's "quoted"`, 'has space # not comment', 'cost $5 and \\back', '', 'plain-value_1.2'];
    for (const v of values) {
      const r = bash(sb, `env_set "${f}" B "$V"; [ "$(env_get "${f}" B)" = "$V" ]`, { V: v });
      expect(r.code, `${v}: ${r.err}`).toBe(0);
    }
    const final = readFileSync(f, 'utf8');
    expect(final).toMatch(/^# c\nA=1\nB=.*\nC=3\n$/);
    expect(final.match(/^B=/gm)).toHaveLength(1);
  });

  it('env_set appends a missing key and env_get returns empty for absent keys', () => {
    const f = join(sb.dir, 't.env');
    writeFileSync(f, 'A=1\n');
    expect(bash(sb, `env_set "${f}" NEW x=y; env_get "${f}" NEW`).out.trim()).toBe('x=y');
    expect(readFileSync(f, 'utf8')).toBe('A=1\nNEW=x=y\n');
    expect(bash(sb, `env_get "${f}" NOPE`).out).toBe('');
    expect(bash(sb, `env_get "${join(sb.dir, 'missing.env')}" A`).out).toBe('');
  });

  it('env_set writes quoted values that Docker Compose parses back (single-quote form)', () => {
    const f = join(sb.dir, 't.env');
    writeFileSync(f, '');
    bash(sb, `env_set "${f}" K 'a b$c'`);
    expect(readFileSync(f, 'utf8')).toBe("K='a b$c'\n");
  });
});

describe('other scripts', () => {
  it('update.sh pulls, rebuilds and prunes', () => {
    mkdirSync(join(sb.root, '.git'));
    const bin = join(sb.dir, 'bin', 'git');
    writeFileSync(bin, '#!/bin/bash\necho "git $*" >> "$STUB_LOG"\n');
    chmodSync(bin, 0o755);
    const r = sb.run('update.sh');
    expect(r.code, r.err).toBe(0);
    const c = sb.calls();
    expect(c).toMatch(/git pull --ff-only[\s\S]*docker compose up -d --build[\s\S]*docker image prune -f/);
  });

  it('backup-now.sh and logs.sh call compose', () => {
    expect(sb.run('backup-now.sh').code).toBe(0);
    expect(sb.run('logs.sh').code).toBe(0);
    const c = sb.calls();
    expect(c).toContain('docker compose exec -T -u node riftbot node dist/backup.js');
    expect(c).toContain('docker compose logs -f --tail 100');
  });
});

describe('deploy-remote.sh remote script', () => {
  it('refuses with a clear message when ~/riftbot-sg exists without .git', () => {
    const r = sb.run('deploy-remote.sh', ['--print', '--repo', 'https://github.com/a/b.git', 'pi@h']);
    expect(r.out).toContain('is not a git checkout');
  });
});

/** A PATH with only the given tools: stubs written here, real ones symlinked. `id -u` prints `uid`. */
function toolDir(sb: Sandbox, name: string, uid: number, stubs: Record<string, string>, real: string[]): string {
  const d = join(sb.dir, name);
  mkdirSync(d);
  const all = {
    id: `#!/bin/bash\nif [ "$1" = -u ]; then echo ${uid}; else exec /usr/bin/id "$@"; fi\n`,
    sudo: '#!/bin/bash\necho "sudo $*" >> "$STUB_LOG"\nexec "$@"\n',
    ...stubs,
  };
  for (const [tool, body] of Object.entries(all)) { writeFileSync(join(d, tool), body); chmodSync(join(d, tool), 0o755); }
  for (const tool of real) {
    const src = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(src, join(d, tool));
  }
  return d;
}

describe('sudo only when not root', () => {
  // ssh runs the remote command locally; git is absent, so the remote script installs it with apt-get.
  const SSH = '#!/bin/bash\neval "${@: -1}"\n';
  const APT = '#!/bin/bash\necho "apt-get $*" >> "$STUB_LOG"\n';
  const deploy = (uid: number) => {
    const path = toolDir(sb, `rbin${uid}`, uid, { ssh: SSH, 'apt-get': APT }, ['bash']);
    sb.run('deploy-remote.sh', ['--repo', 'https://github.com/a/b.git', 'root@h'], { env: { PATH: path } });
    return sb.calls();
  };

  it('deploy-remote installs git without sudo as root', () => {
    const c = deploy(0);
    expect(c).toContain('apt-get install -y git');
    expect(c).not.toMatch(/sudo/);
  });

  it('deploy-remote uses sudo for a non-root user', () => {
    expect(deploy(1000)).toContain('sudo apt-get install -y git');
  });

  it('docker_run never uses sudo as root, and falls back to sudo otherwise', () => {
    const broken = join(sb.dir, 'docker-broken');
    writeFileSync(broken, '');
    for (const uid of [0, 1000]) {
      const path = `${toolDir(sb, `dbin${uid}`, uid, {}, [])}:${join(sb.dir, 'bin')}:${process.env.PATH}`;
      writeFileSync(sb.log, '');
      const r = bash(sb, 'docker_run ps', { PATH: path, STUB_LOG: sb.log, STUB_DOCKER_BROKEN: broken });
      expect(r.code, r.err).toBe(0);
      if (uid === 0) expect(sb.calls()).not.toMatch(/sudo/);
      else expect(sb.calls()).toContain('sudo docker ps');
    }
  });
});

describe('deploy-remote.sh --print', () => {
  const REPO = 'https://github.com/example/riftbot-sg.git';
  const print = (args: string[], opts = {}) => sb.run('deploy-remote.sh', ['--print', ...args], opts);

  it('builds an ssh -t command with key, host, branch and repo', () => {
    const r = print(['-i', '/k/my key.pem', '--branch', 'dev', '--repo', REPO, 'ubuntu@ec2-1-2-3-4.compute.amazonaws.com']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/^ssh -t -i /);
    expect(r.out).toContain("'/k/my key.pem'");
    expect(r.out).toContain('ubuntu@ec2-1-2-3-4.compute.amazonaws.com');
    expect(r.out).toContain(REPO);
    expect(r.out).toContain('dev');
    expect(r.out).toContain('scripts/setup.sh');
    expect(r.out).toMatch(/apt-get/);
    expect(r.out).toMatch(/dnf/);
  });

  it('defaults the repo to the local origin converted to https, without credentials', () => {
    const git = (...a: string[]) => spawnSync('git', a, { cwd: sb.root, encoding: 'utf8' });
    git('init', '-q');
    git('remote', 'add', 'origin', 'git@github.com:acme/riftbot-sg.git');
    const first = print(['pi@raspberrypi']);
    expect(first.out, first.err).toContain('https://github.com/acme/riftbot-sg.git');
    git('remote', 'set-url', 'origin', 'https://user:tok3n@github.com/acme/riftbot-sg');
    const r = print(['pi@raspberrypi']);
    expect(r.out).toContain('https://github.com/acme/riftbot-sg');
    expect(r.out).not.toContain('tok3n');
  });

  it('rejects a missing host, unknown options and option-like values', () => {
    expect(print(['--repo', REPO]).code).not.toBe(0);
    expect(print(['--bogus', 'pi@h']).code).not.toBe(0);
    expect(print(['--repo', '-oProxyCommand=x', 'pi@h']).code).not.toBe(0);
    expect(print(['--repo', REPO, '-oProxyCommand=x']).code).not.toBe(0);
    expect(print(['--repo', REPO, '--branch', 'a;b', 'pi@h']).code).not.toBe(0);
  });

  it('fails clearly when there is no origin and no --repo', () => {
    const r = print(['pi@raspberrypi']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/--repo/);
  });
});
