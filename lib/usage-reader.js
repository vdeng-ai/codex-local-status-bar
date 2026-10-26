import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {LogUsageReader} from './log-reader.js';
import {SessionWorkerReader} from './session-worker-reader.js';
import {mergeQuotaPools} from './rate-limits.js';

async function readWithDeadline(reader, name, parent, timeoutSeconds) {
  const cancellable = new Gio.Cancellable();
  let timeoutId = 0;
  let cancelId = 0;
  try {
    return await new Promise((resolve, reject) => {
      const cancel = () => {
        reject(new Error('Cancelled'));
        cancellable.cancel();
      };
      if (parent?.is_cancelled()) {
        cancel();
        return;
      }
      cancelId = parent?.connect(cancel) ?? 0;
      timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSeconds, () => {
        timeoutId = 0;
        // Settle independently of the source's callback: cancellation alone
        // cannot release a refresh when that callback never arrives.
        reject(new Error(`${name} read timed out after ${timeoutSeconds}s`));
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
      });
      Promise.resolve().then(() => reader.readLatest(cancellable)).then(resolve, reject);
    });
  } finally {
    if (timeoutId)
      GLib.Source.remove(timeoutId);
    if (cancelId)
      parent.disconnect(cancelId);
  }
}

function tagPool(pool, sourceKind) {
  const windows = new Map(pool.windows.map(window => [window, {...window, sourceKind}]));
  return {
    ...pool,
    windows: [...windows.values()],
    primary: windows.get(pool.primary) ?? null,
    secondary: windows.get(pool.secondary) ?? null,
  };
}

function sessionPool(usage) {
  if (!usage || (!usage.fiveHour && !usage.weekly))
    return null;

  const windows = [usage.fiveHour, usage.weekly].filter(Boolean);
  return tagPool({
    id: 'codex',
    name: 'Codex',
    limitName: null,
    primary: usage.fiveHour ?? null,
    secondary: usage.weekly ?? null,
    windows,
    activeLimit: null,
    planType: null,
    observedAtMs: usage.observedAtMs,
  }, 'session-jsonl');
}

function poolTime(pool) {
  return Number.isFinite(pool?.observedAtMs) ? pool.observedAtMs : -Infinity;
}

function newestCodexPool(logPool, session) {
  const fallback = sessionPool(session);
  return mergeQuotaPools(logPool, fallback);
}

export class LocalUsageReader {
  constructor({sourceTimeoutSeconds = 30, retryBaseSeconds = 60} = {}) {
    this._logReader = new LogUsageReader();
    this._sessionReader = new SessionWorkerReader();
    this._sourceTimeoutSeconds = sourceTimeoutSeconds;
    this._retryBaseSeconds = retryBaseSeconds;
    this._failures = new Map();
  }

  clearCache() {
    this._logReader.clearCache();
    this._sessionReader.clearCache();
  }

  destroy() {
    this._sessionReader.destroy();
    this._failures.clear();
  }

  async _readSource(reader, name, cancellable) {
    if (cancellable?.is_cancelled())
      throw new Error('Cancelled');
    const failure = this._failures.get(name);
    if (failure && GLib.get_monotonic_time() < failure.retryAtUs)
      throw failure.error;
    try {
      const result = await readWithDeadline(reader, name, cancellable, this._sourceTimeoutSeconds);
      this._failures.delete(name);
      return result;
    } catch (error) {
      if (!cancellable?.is_cancelled()) {
        const count = Math.min((failure?.count ?? 0) + 1, 4);
        const delay = Math.min(300, this._retryBaseSeconds * 2 ** (count - 1));
        this._failures.set(name, {
          count, error, retryAtUs: GLib.get_monotonic_time() + delay * 1_000_000,
        });
      }
      throw error;
    }
  }

  async readLatest(cancellable = null) {
    const [logResult, sessionResult] = await Promise.allSettled([
      this._readSource(this._logReader, 'Response log', cancellable),
      this._readSource(this._sessionReader, 'Session JSONL', cancellable),
    ]);

    if (cancellable?.is_cancelled())
      throw new Error('Cancelled');

    const logUsage = logResult.status === 'fulfilled' ? logResult.value : null;
    const sessionUsage = sessionResult.status === 'fulfilled' ? sessionResult.value : null;

    const pools = (logUsage?.pools ?? []).map(pool => tagPool(pool, 'local-response-log'));
    const logCodexIndex = pools.findIndex(pool => pool.id === 'codex');
    const logCodex = logCodexIndex >= 0 ? pools[logCodexIndex] : null;
    const codex = newestCodexPool(logCodex, sessionUsage);

    if (codex) {
      if (logCodexIndex >= 0)
        pools[logCodexIndex] = codex;
      else
        pools.unshift(codex);
    }

    pools.sort((a, b) => {
      if (a.id === 'codex')
        return -1;
      if (b.id === 'codex')
        return 1;
      return a.name.localeCompare(b.name);
    });

    const observedAtMs = pools.reduce(
      (latest, pool) => Math.max(latest, poolTime(pool)),
      -Infinity,
    );

    const codexPool = pools.find(pool => pool.id === 'codex') ?? null;
    const fiveHour = codexPool?.windows.find(window => window.kind === 'fiveHour') ?? null;
    const weekly = codexPool?.windows.find(window => window.kind === 'weekly') ?? null;
    const logError = logResult.status === 'rejected' ? logResult.reason : null;
    const sessionError = sessionResult.status === 'rejected' ? sessionResult.reason : null;
    const hasError = Boolean(logError || sessionError);
    const sources = new Set(pools.flatMap(pool => pool.windows.map(window => window.sourceKind)));

    return {
      pools,
      fiveHour,
      weekly,
      observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : null,
      sourceKind: sources.size > 1 ? 'mixed-local' : [...sources][0] ?? 'unavailable',
      readState: pools.length ? (hasError ? 'degraded' : 'ok') : (hasError ? 'error' : 'empty'),
      logPath: logUsage?.sourcePath ?? null,
      sessionsPath: sessionUsage?.sessionsPath ?? this._sessionReader.sessionsPath,
      scannedFiles: sessionUsage?.scannedFiles ?? 0,
      scannedDirectories: sessionUsage?.scannedDirectories ?? 0,
      readBytes: sessionUsage?.readBytes ?? 0,
      logError,
      sessionError,
    };
  }
}
