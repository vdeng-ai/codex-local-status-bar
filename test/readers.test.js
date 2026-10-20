import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, mkdir, rm, readFile, writeFile, utimes, chmod} from 'node:fs/promises';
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

async function database(home, rows) {
  const path = join(home, 'logs_2.sqlite');
  const statements = ['CREATE TABLE logs (id INTEGER PRIMARY KEY, ts INTEGER, ts_nanos INTEGER, feedback_log_body TEXT);'];
  rows.forEach(([ts, headers], index) => {
    const body = typeof headers === 'string' ? headers : `trace headers=${JSON.stringify(headers)} status=200`;
    statements.push(`INSERT INTO logs VALUES (${index + 1}, ${ts}, 0, '${body.replaceAll("'", "''")}');`);
  });
  await run('sqlite3', [path, statements.join('\n')]);
  return path;
}

function headers(used = '12') {
  return {
    'x-codex-primary-used-percent': used,
    'x-codex-primary-window-minutes': '300',
    'x-codex-secondary-used-percent': '17',
    'x-codex-secondary-window-minutes': '10080',
    'x-base-model-inference-primary-used-percent': '0',
    'x-base-model-inference-primary-window-minutes': '10080',
    'x-base-model-inference-limit-name': 'gpt-reserve',
  };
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

test('finishes a refresh while Shell redraw work keeps the main loop busy', async t => {
  const home = await fixture(t);
  await writeFile(join(home, 'sessions', 'busy-shell.jsonl'), event('2026-10-12T02:00:00Z'));
  const usage = await read(home, `
    const Gio = imports.gi.Gio;
    const cancellable = new Gio.Cancellable();
    // Shell redraws run ahead of DEFAULT_IDLE. A continuously ready redraw
    // source must not prevent the reader from starting or completing.
    let redraw = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => GLib.SOURCE_CONTINUE);
    const deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
      cancellable.cancel();
      GLib.Source.remove(redraw);
      redraw = 0;
      return GLib.SOURCE_REMOVE;
    });
    try {
      const refreshed = await reader.readLatest(cancellable);
      probe.remaining = refreshed.fiveHour?.remainingPercent;
    } catch (error) {
      probe.error = error.message;
    } finally {
      if (redraw)
        GLib.Source.remove(redraw);
      if (!cancellable.is_cancelled())
        GLib.Source.remove(deadline);
    }
  `);
  assert.equal(usage.probe.error, undefined);
  assert.equal(usage.probe.remaining, 75);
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

test('extracts unordered quota fields without delimiters and excludes unrelated headers', async t => {
  const home = await fixture(t);
  const path = await database(home, [[1791630000, {
    'set-cookie': 'PRIVATE_SENTINEL=}"value', ...headers(),
    'x-models-etag': 'unrelated', 'x-codex-active-limit': 'premium',
  }]]);
  const usage = await read(home);
  assert.equal(usage.logError, null);
  assert.equal(usage.fiveHour.remainingPercent, 88);
  assert.equal(usage.weekly.remainingPercent, 83);
  assert.equal(usage.pools.find(pool => pool.id === 'base_model_inference').name, 'GPT Reserve');

  // Check the actual SQLite output, before the GJS parser can discard fields.
  const source = await readFile(new URL('../lib/log-reader.js', import.meta.url), 'utf8');
  const query = source.match(/const RATE_LIMIT_QUERY = `([\s\S]*?)`\.trim/)[1];
  const {stdout} = await run('sqlite3', ['-readonly', '-json', path, query]);
  assert.doesNotMatch(stdout, /PRIVATE_SENTINEL|set-cookie|x-models-etag/);
});

test('recovers earlier valid rows and independent pools when newer quota metadata is incomplete', async t => {
  const home = await fixture(t);
  await database(home, [
    [1791626400, headers()],
    [1791630000, {'x-codex-primary-used-percent': '25', 'x-codex-primary-window-minutes': '300'}],
    [1791633600, 'headers={"x-codex-primary-used-percent": "broken"'],
  ]);
  const usage = await read(home);
  assert.equal(usage.logError, null);
  assert.equal(usage.fiveHour.remainingPercent, 75);
  assert.equal(usage.weekly.remainingPercent, 83);
  assert.equal(usage.pools.find(pool => pool.id === 'base_model_inference').primary.remainingPercent, 100);
});

test('reports SQLite failures and distinguishes empty data from failed or degraded reads', async t => {
  const home = await fixture(t);
  let usage = await read(home);
  assert.equal(usage.readState, 'empty');
  assert.equal(usage.logError, null);
  assert.equal(usage.sourceKind, 'unavailable');

  await run('sqlite3', [join(home, 'logs_2.sqlite'), 'CREATE TABLE unrelated (id INTEGER);']);
  usage = await read(home);
  assert.equal(usage.readState, 'error');
  assert.match(usage.logError, /sqlite3 query failed.*no such table: logs/);
  await writeFile(join(home, 'sessions', 'fallback.jsonl'), event('2026-10-10T10:00:00Z'));
  usage = await read(home);
  assert.equal(usage.readState, 'degraded');
  assert.equal(usage.fiveHour.remainingPercent, 75);
  assert.match(usage.logError, /no such table: logs/);
  assert.equal(usage.sourceKind, 'session-jsonl');
});

test('a stalled session read times out, preserves log quotas, and can refresh again', async t => {
  const home = await fixture(t);
  await database(home, [[1791630000, headers()]]);
  const usage = await read(home, `
    reader._sourceTimeoutSeconds = 1;
    const original = reader._sessionReader.readLatest;
    let sourceCancellable;
    reader._sessionReader.readLatest = cancellable => {
      sourceCancellable = cancellable;
      return new Promise(() => {});
    };
    const start = GLib.get_monotonic_time();
    const stalled = await reader.readLatest();
    probe.elapsedMs = (GLib.get_monotonic_time() - start) / 1000;
    probe.error = stalled.sessionError?.message;
    probe.state = stalled.readState;
    probe.remaining = stalled.fiveHour?.remainingPercent;
    probe.cancelled = sourceCancellable.is_cancelled();
    reader._sessionReader.readLatest = original;
  `);
  assert.match(usage.probe.error, /Session JSONL read timed out after 1s/);
  assert.equal(usage.probe.state, 'degraded');
  assert.equal(usage.probe.remaining, 88);
  assert.equal(usage.probe.cancelled, true);
  assert.ok(usage.probe.elapsedMs < 3000);
  assert.equal(usage.readState, 'ok');
  assert.equal(usage.fiveHour.remainingPercent, 88);
});

test('cancellation releases a refresh even if both source callbacks never arrive', async t => {
  const home = await fixture(t);
  const usage = await read(home, `
    const Gio = imports.gi.Gio;
    const originals = [reader._logReader.readLatest, reader._sessionReader.readLatest];
    const sources = [];
    for (const source of [reader._logReader, reader._sessionReader]) {
      source.readLatest = cancellable => {
        sources.push(cancellable);
        return new Promise(() => {});
      };
    }
    const parent = new Gio.Cancellable();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
      parent.cancel();
      return GLib.SOURCE_REMOVE;
    });
    const start = GLib.get_monotonic_time();
    try { await reader.readLatest(parent); }
    catch (error) { probe.error = error.message; }
    probe.elapsedMs = (GLib.get_monotonic_time() - start) / 1000;
    probe.cancelled = sources.length === 2 && sources.every(source => source.is_cancelled());
    [reader._logReader.readLatest, reader._sessionReader.readLatest] = originals;
  `);
  assert.equal(usage.probe.error, 'Cancelled');
  assert.equal(usage.probe.cancelled, true);
  assert.ok(usage.probe.elapsedMs < 1000);
  assert.equal(usage.readState, 'empty');
});

test('surfaces session permission errors rather than reporting an empty scan', async t => {
  const home = await fixture(t);
  const directory = join(home, 'sessions');
  await chmod(directory, 0);
  try {
    const usage = await read(home);
    assert.equal(usage.readState, 'error');
    assert.match(usage.sessionError, /Permission denied/i);
  } finally {
    await chmod(directory, 0o700);
  }
});

test('cancellation terminates an in-flight SQLite subprocess', async t => {
  const home = await fixture(t);
  await database(home, []);
  const fake = join(home, 'slow-sqlite');
  await writeFile(fake, '#!/bin/sh\nexec sleep 30\n', {mode: 0o700});
  const usage = await read(home, `
    const Gio = imports.gi.Gio;
    reader._logReader._sqlite3 = ${JSON.stringify(fake)};
    const cancellable = new Gio.Cancellable();
    GLib.timeout_add(0, 100, () => {cancellable.cancel(); return GLib.SOURCE_REMOVE;});
    const start = GLib.get_monotonic_time();
    try { await reader.readLatest(cancellable); }
    catch (error) {probe.cancelled = error.message === 'Cancelled';}
    probe.elapsedMs = (GLib.get_monotonic_time() - start) / 1000;
    reader._logReader._sqlite3 = null;
  `);
  assert.equal(usage.probe.cancelled, true);
  assert.ok(usage.probe.elapsedMs < 3000);
});

test('bounds a stalled SQLite query and reports its timeout', async t => {
  const home = await fixture(t);
  await database(home, []);
  const fake = join(home, 'stalled-sqlite');
  await writeFile(fake, '#!/bin/sh\nexec sleep 30\n', {mode: 0o700});
  const uri = new URL('../lib/log-reader.js', import.meta.url).href;
  const usage = await read(home, `
    const {LogUsageReader} = await import(${JSON.stringify(uri)});
    reader._logReader = new LogUsageReader({queryTimeoutSeconds: 1});
    reader._logReader._sqlite3 = ${JSON.stringify(fake)};
    const stalled = await reader.readLatest();
    probe.error = stalled.logError?.message;
    probe.state = stalled.readState;
    reader._logReader._sqlite3 = null;
  `);
  assert.equal(usage.probe.state, 'error');
  assert.match(usage.probe.error, /query timed out after 1s/);
});

test('a newer partial session preserves the log weekly window in the complete reader', async t => {
  const home = await fixture(t);
  await database(home, [[1791626400, headers()]]);
  const partial = JSON.parse(event('2026-10-10T11:00:00Z', 25));
  partial.payload.rate_limits.secondary = null;
  await writeFile(join(home, 'sessions', 'partial.jsonl'), JSON.stringify(partial));
  const usage = await read(home);
  assert.equal(usage.readState, 'ok');
  assert.equal(usage.fiveHour.remainingPercent, 75);
  assert.equal(usage.weekly.remainingPercent, 83);
});
