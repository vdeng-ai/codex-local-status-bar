import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, mkdir, rm, writeFile, utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import test from 'node:test';

const run = promisify(execFile);
const readerUri = new URL('../lib/usage-reader.js', import.meta.url).href;

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'codex-reader-test-'));
  await mkdir(join(home, 'sessions'));
  t.after(() => rm(home, {recursive: true, force: true}));
  return home;
}

function event(timestamp, used = 25) {
  return JSON.stringify({timestamp, type: 'event_msg', payload: {
    type: 'token_count', rate_limits: {
      limit_id: 'codex',
      primary: {used_percent: used, window_minutes: 300, resets_at: 1999999999},
      secondary: {used_percent: used + 10, window_minutes: 10080, resets_at: 1999999999},
    },
  }}) + '\n';
}

async function read(home, code = '') {
  const {stdout} = await run('gjs', ['-c', `
    const GLib = imports.gi.GLib;
    const loop = new GLib.MainLoop(null, false);
    import(GLib.getenv('READER_URI')).then(async ({LocalUsageReader}) => {
      const reader = new LocalUsageReader();
      ${code}
      const usage = await reader.readLatest();
      print(JSON.stringify({...usage,
        logError: usage.logError?.message ?? null,
        sessionError: usage.sessionError?.message ?? null,
      }));
    }).catch(error => {printerr(error.stack); imports.system.exit(1);})
      .finally(() => loop.quit());
    loop.run();
  `], {env: {...process.env, CODEX_HOME: home, READER_URI: readerUri}, timeout: 30000});
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

test('selects quota event timestamps rather than transcript mtimes', async t => {
  const home = await fixture(t);
  const oldFile = join(home, 'sessions', 'old-quota.jsonl');
  const newFile = join(home, 'sessions', 'new-quota.jsonl');
  await writeFile(oldFile, event('2026-10-10T09:00:00Z', 10));
  await writeFile(newFile, event('2026-10-10T11:00:00Z', 30));
  await utimes(oldFile, 1791633600, 1791633600);
  await utimes(newFile, 1791630000, 1791630000);
  const usage = await read(home);
  assert.equal(usage.fiveHour.remainingPercent, 70);
  assert.equal(usage.weekly.remainingPercent, 60);
  assert.equal(usage.observedAtMs, Date.parse('2026-10-10T11:00:00Z'));
  assert.equal(usage.scannedFiles, 2);
});
