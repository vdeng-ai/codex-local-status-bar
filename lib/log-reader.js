import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {mergeQuotaPools, parseResponseHeaderPools} from './rate-limits.js';

const LOG_ATTRIBUTES = [
  'standard::name',
  'standard::type',
  'time::modified',
  'time::modified-usec',
].join(',');

// Extract a complete JSON header object inside SQLite, then return only known
// quota fields. Unrelated headers never cross the subprocess/GJS boundary.
const RATE_LIMIT_QUERY = `
WITH RECURSIVE
recent_logs AS (
  SELECT id, ts, ts_nanos, feedback_log_body
  FROM logs
  WHERE feedback_log_body LIKE '%-used-percent%'
  ORDER BY ts DESC, ts_nanos DESC, id DESC
  LIMIT 64
),
header_bodies AS (
  SELECT id, ts, ts_nanos,
    CASE WHEN instr(feedback_log_body, 'headers=') > 0
      THEN ltrim(substr(feedback_log_body, instr(feedback_log_body, 'headers=') + 8))
      ELSE ltrim(feedback_log_body)
    END AS body
  FROM recent_logs
),
header_ends(id, ts, ts_nanos, body, end_at, attempts) AS (
  SELECT id, ts, ts_nanos, body, instr(body, '}'), 1
  FROM header_bodies
  WHERE substr(body, 1, 1) = '{'
  UNION ALL
  SELECT id, ts, ts_nanos, body,
    end_at + instr(substr(body, end_at + 1), '}'), attempts + 1
  FROM header_ends
  WHERE end_at > 0 AND attempts < 64
    AND NOT json_valid(substr(body, 1, end_at))
    AND instr(substr(body, end_at + 1), '}') > 0
),
quota_fields AS (
  SELECT h.id, h.ts, h.ts_nanos, lower(j.key) AS key, CAST(j.value AS TEXT) AS value
  FROM header_ends AS h,
    json_each(CASE WHEN json_valid(substr(h.body, 1, h.end_at))
      THEN substr(h.body, 1, h.end_at) ELSE '{}' END) AS j
  WHERE j.type IN ('text', 'integer', 'real')
    AND length(CAST(j.value AS TEXT)) <= 256
    AND (
      lower(j.key) GLOB 'x-*-primary-used-percent' OR
      lower(j.key) GLOB 'x-*-secondary-used-percent' OR
      lower(j.key) GLOB 'x-*-primary-window-minutes' OR
      lower(j.key) GLOB 'x-*-secondary-window-minutes' OR
      lower(j.key) GLOB 'x-*-primary-reset-at' OR
      lower(j.key) GLOB 'x-*-secondary-reset-at' OR
      lower(j.key) GLOB 'x-*-primary-reset-after-seconds' OR
      lower(j.key) GLOB 'x-*-secondary-reset-after-seconds' OR
      lower(j.key) GLOB 'x-*-limit-name' OR
      lower(j.key) IN ('x-codex-active-limit', 'x-codex-plan-type')
    )
)
SELECT id, ts, ts_nanos, json_group_object(key, value) AS quota_headers
FROM quota_fields
GROUP BY id, ts, ts_nanos
ORDER BY ts DESC, ts_nanos DESC, id DESC;
`.trim();

function getCodexHome() {
  const codexHome = GLib.getenv('CODEX_HOME');
  return codexHome && codexHome.trim()
    ? codexHome
    : GLib.build_filenamev([GLib.get_home_dir(), '.codex']);
}

function mtimeMicroseconds(info) {
  const seconds = info.get_attribute_uint64('time::modified');
  const microseconds = info.get_attribute_uint32('time::modified-usec');
  return Number(seconds) * 1_000_000 + Number(microseconds);
}

function enumerateChildrenAsync(directory, cancellable = null) {
  return new Promise((resolve, reject) => {
    directory.enumerate_children_async(
      LOG_ATTRIBUTES,
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      GLib.PRIORITY_DEFAULT,
      cancellable,
      (source, result) => {
        try {
          resolve(source.enumerate_children_finish(result));
        } catch (error) {
          reject(error);
        }
      },
    );
  });
}

function nextFilesAsync(enumerator, count, cancellable = null) {
  return new Promise((resolve, reject) => {
    enumerator.next_files_async(
      count,
      GLib.PRIORITY_DEFAULT,
      cancellable,
      (source, result) => {
        try {
          resolve(source.next_files_finish(result));
        } catch (error) {
          reject(error);
        }
      },
    );
  });
}

function closeEnumeratorAsync(enumerator, cancellable = null) {
  return new Promise(resolve => {
    enumerator.close_async(
      GLib.PRIORITY_DEFAULT,
      cancellable,
      (source, result) => {
        try {
          source.close_finish(result);
        } catch {
          // Nothing to do. A future refresh can enumerate again.
        }
        resolve();
      },
    );
  });
}

function communicateUtf8Async(process, cancellable = null, timeoutSeconds = 15) {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const cancelId = cancellable?.connect(() => process.force_exit()) ?? 0;
    const timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSeconds, () => {
      timedOut = true;
      process.force_exit();
      return GLib.SOURCE_REMOVE;
    });
    process.communicate_utf8_async(null, cancellable, (source, result) => {
      try {
        const [success, stdout, stderr] = source.communicate_utf8_finish(result);
        if (timedOut)
          throw new Error(`sqlite3 query timed out after ${timeoutSeconds}s`);
        if (!success || !source.get_successful()) {
          const status = source.get_if_exited() ? source.get_exit_status() : 'terminated';
          throw new Error(`sqlite3 query failed (${status}): ${stderr?.trim() || 'no diagnostic output'}`);
        }
        resolve(stdout ?? '');
      } catch (error) {
        reject(error);
      } finally {
        if (!timedOut)
          GLib.Source.remove(timeoutId);
        if (cancelId)
          cancellable.disconnect(cancelId);
      }
    });
    if (cancellable?.is_cancelled())
      process.force_exit();
  });
}

async function findLatestLogsDatabase(codexHome, cancellable = null) {
  const root = Gio.File.new_for_path(codexHome);
  let enumerator = null;
  const candidates = [];

  try {
    enumerator = await enumerateChildrenAsync(root, cancellable);
    while (true) {
      const infos = await nextFilesAsync(enumerator, 64, cancellable);
      if (!infos || infos.length === 0)
        break;

      for (const info of infos) {
        const name = info.get_name();
        if (info.get_file_type() !== Gio.FileType.REGULAR ||
            !/^logs_\d+\.sqlite$/.test(name))
          continue;

        candidates.push({
          path: GLib.build_filenamev([codexHome, name]),
          mtimeUs: mtimeMicroseconds(info),
        });
      }
    }
  } catch (error) {
    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
      return null;
    throw error;
  } finally {
    if (enumerator)
      await closeEnumeratorAsync(enumerator, cancellable);
  }

  candidates.sort((a, b) => b.mtimeUs - a.mtimeUs);
  return candidates[0]?.path ?? null;
}

export class LogUsageReader {
  constructor({queryTimeoutSeconds = 15} = {}) {
    this.codexHome = getCodexHome();
    this._sqlite3 = GLib.find_program_in_path('sqlite3');
    this._queryTimeoutSeconds = queryTimeoutSeconds;
  }

  get available() {
    return Boolean(this._sqlite3);
  }

  clearCache() {
    // Queries are intentionally uncached so each refresh can observe the latest
    // response headers already written by Codex.
  }

  async readLatest(cancellable = null) {
    if (cancellable?.is_cancelled())
      throw new Error('Cancelled');
    if (!this._sqlite3)
      return null;

    const databasePath = await findLatestLogsDatabase(this.codexHome, cancellable);
    if (!databasePath)
      return null;
    if (cancellable?.is_cancelled())
      throw new Error('Cancelled');

    const process = Gio.Subprocess.new(
      [this._sqlite3, '-readonly', '-json', databasePath, RATE_LIMIT_QUERY],
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    );
    const stdout = await communicateUtf8Async(process, cancellable, this._queryTimeoutSeconds);
    const rows = JSON.parse(stdout || '[]');
    const byPool = new Map();
    for (const row of rows) {
      const seconds = Number(row.ts);
      const nanos = Number(row.ts_nanos);
      const observedAtMs = Number.isFinite(seconds)
        ? seconds * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1_000_000) : 0)
        : null;
      for (const pool of parseResponseHeaderPools(row.quota_headers, observedAtMs))
        byPool.set(pool.id, mergeQuotaPools(byPool.get(pool.id), pool));
    }
    const pools = [...byPool.values()];
    if (!pools.length)
      return null;
    const observedAtMs = Math.max(...pools.map(pool => pool.observedAtMs ?? -Infinity));

    return {
      sourceKind: 'local-response-log',
      sourcePath: databasePath,
      pools,
      observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : null,
    };
  }
}
