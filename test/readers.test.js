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
      const probe = {};
      ${code}
      const usage = await reader.readLatest();
      print(JSON.stringify({...usage,
        probe,
        logError: usage.logError?.message ?? null,
        sessionError: usage.sessionError?.message ?? null,
      }));
      reader.destroy();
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
  assert.equal(usage.sessionError, null);
  assert.equal(usage.fiveHour.remainingPercent, 70);
  assert.equal(usage.weekly.remainingPercent, 60);
  assert.equal(usage.observedAtMs, Date.parse('2026-10-10T11:00:00Z'));
  assert.equal(usage.scannedFiles, 2);
});

test('reads only appended bytes, retains partial UTF-8 tails, and indexes new directories', async t => {
  const home = await fixture(t);
  const path = join(home, 'sessions', 'append.jsonl');
  const latest = event('2026-10-10T12:00:00Z', 40);
  const extra = Buffer.from(latest.replace('"codex"', '"codex","note":"配额🌟"'));
  const split = extra.indexOf(Buffer.from('🌟')) + 2;
  await writeFile(path, event('2026-10-10T09:00:00Z', 10));
  const usage = await read(home, `
    const Gio = imports.gi.Gio;
    const path = GLib.build_filenamev([GLib.getenv('CODEX_HOME'), 'sessions', 'append.jsonl']);
    const file = Gio.File.new_for_path(path);
    const first = await reader.readLatest();
    const unchanged = await reader.readLatest();
    probe.firstBytes = first.readBytes;
    probe.unchangedBytes = unchanged.readBytes;
    probe.unchangedDirectories = unchanged.scannedDirectories;
    const append = bytes => {
      const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
      stream.write_all(new Uint8Array(bytes), null);
      stream.close(null);
    };
    append(${JSON.stringify([...extra.subarray(0, split)])});
    await new Promise(resolve => GLib.timeout_add(0, 50, () => {resolve(); return GLib.SOURCE_REMOVE;}));
    const partial = await reader.readLatest();
    probe.partialRemaining = partial.fiveHour.remainingPercent;
    append(${JSON.stringify([...extra.subarray(split)])});
    await new Promise(resolve => GLib.timeout_add(0, 50, () => {resolve(); return GLib.SOURCE_REMOVE;}));
    const appended = await reader.readLatest();
    probe.appendedBytes = partial.readBytes + appended.readBytes;
    probe.appendedRemaining = appended.fiveHour.remainingPercent;
    const newDir = GLib.build_filenamev([GLib.getenv('CODEX_HOME'), 'sessions', 'nested']);
    GLib.mkdir_with_parents(newDir, 0o700);
    GLib.file_set_contents(GLib.build_filenamev([newDir, 'new.jsonl']), ${JSON.stringify(event('2026-10-10T13:00:00Z', 50))});
    await new Promise(resolve => GLib.timeout_add(0, 50, () => {resolve(); return GLib.SOURCE_REMOVE;}));
  `);
  assert.equal(usage.sessionError, null);
  assert.ok(usage.probe.firstBytes > 0);
  assert.equal(usage.probe.unchangedBytes, 0);
  assert.equal(usage.probe.unchangedDirectories, 0);
  assert.equal(usage.probe.partialRemaining, 90);
  assert.equal(usage.probe.appendedBytes, extra.length);
  assert.equal(usage.probe.appendedRemaining, 60);
  assert.equal(usage.fiveHour.remainingPercent, 50);
});

test('bounds large transcript lines and resets cache when a file is replaced', async t => {
  const home = await fixture(t);
  const path = join(home, 'sessions', 'large.jsonl');
  const line = JSON.stringify({type: 'event_msg', payload: {text: 'x'.repeat(1000)}}) + '\n';
  await writeFile(path, 'x'.repeat(2 * 1024 * 1024) + '\n' + line.repeat(16000) + event('2026-10-10T10:00:00Z'));
  const usage = await read(home, `
    let ticks = 0;
    const id = GLib.timeout_add(0, 1, () => {ticks++; return GLib.SOURCE_CONTINUE;});
    const first = await reader.readLatest();
    GLib.Source.remove(id);
    probe.ticks = ticks;
    probe.firstRemaining = first.fiveHour.remainingPercent;
    const path = GLib.build_filenamev([GLib.getenv('CODEX_HOME'), 'sessions', 'large.jsonl']);
    GLib.file_set_contents(path, ${JSON.stringify(event('2026-10-10T11:00:00Z', 60))});
    await new Promise(resolve => GLib.timeout_add(0, 50, () => {resolve(); return GLib.SOURCE_REMOVE;}));
  `);
  assert.equal(usage.sessionError, null);
  assert.equal(usage.probe.firstRemaining, 75);
  assert.ok(usage.probe.ticks >= 5, 'main-loop timer must run during a large read');
  assert.equal(usage.fiveHour.remainingPercent, 40);
});
