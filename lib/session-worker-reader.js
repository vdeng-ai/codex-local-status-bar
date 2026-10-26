import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MAX_RESPONSE_BYTES = 16 * 1024;
const READ_CHUNK_BYTES = 4096;

async function readResponse(stream, cancellable) {
  // DataInputStream.read_line_async() buffers until a newline with no limit.
  // A broken worker must never fill the compositor's heap through this pipe.
  const chunks = [];
  let length = 0;
  while (true) {
    const bytes = await new Promise((resolve, reject) => {
      stream.read_bytes_async(READ_CHUNK_BYTES, GLib.PRIORITY_DEFAULT, cancellable,
        (source, result) => {
          try { resolve(source.read_bytes_finish(result)); } catch (error) { reject(error); }
        });
    });
    const data = bytes.get_data();
    if (!data?.length)
      throw new Error('Session worker exited before returning quota data');
    length += data.length;
    if (length > MAX_RESPONSE_BYTES)
      throw new Error('Session worker response exceeds 16 KiB limit');
    chunks.push(data);
    const newline = data.indexOf(10);
    if (newline < 0)
      continue;
    if (newline !== data.length - 1)
      throw new Error('Session worker returned unexpected extra data');
    const response = new Uint8Array(length - 1);
    let offset = 0;
    for (const chunk of chunks) {
      const part = chunk.subarray(0, Math.min(chunk.length, response.length - offset));
      response.set(part, offset);
      offset += part.length;
    }
    return JSON.parse(new TextDecoder().decode(response));
  }
}

function quotaSummary(usage, sessionsPath) {
  const invalid = () => { throw new Error('Invalid session worker quota summary'); };
  const timestamp = value => value === null || Number.isFinite(value);
  if (!usage || typeof usage !== 'object' || !timestamp(usage.observedAtMs))
    invalid();
  const summary = {sessionsPath, observedAtMs: usage.observedAtMs};
  for (const key of ['scannedFiles', 'scannedDirectories', 'readBytes']) {
    if (!Number.isSafeInteger(usage[key]) || usage[key] < 0)
      invalid();
    summary[key] = usage[key];
  }
  for (const kind of ['fiveHour', 'weekly']) {
    const limit = usage[kind];
    if (limit === null) {
      summary[kind] = null;
      continue;
    }
    if (!limit || limit.kind !== kind ||
        !Number.isFinite(limit.remainingPercent) || limit.remainingPercent < 0 || limit.remainingPercent > 100 ||
        !Number.isFinite(limit.usedPercent) || limit.usedPercent < 0 || limit.usedPercent > 100 ||
        !Number.isFinite(limit.windowMinutes) || limit.windowMinutes <= 0 ||
        !timestamp(limit.resetsAtMs) || !timestamp(limit.observedAtMs))
      invalid();
    // Whitelist the wire fields rather than retaining arbitrary worker objects.
    summary[kind] = {
      kind, usedPercent: limit.usedPercent, remainingPercent: limit.remainingPercent,
      windowMinutes: limit.windowMinutes, resetsAtMs: limit.resetsAtMs,
      observedAtMs: limit.observedAtMs,
    };
  }
  return summary;
}

function writeRequest(stream, request, cancellable) {
  return new Promise((resolve, reject) => {
    stream.write_all_async(new TextEncoder().encode(`${JSON.stringify(request)}\n`),
      GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
        try { source.write_all_finish(result); resolve(); } catch (error) { reject(error); }
      });
  });
}

// Keep transcript parsing and its garbage collection outside GNOME Shell.
// A single child retains the session index/append cache between refreshes and
// returns quota metadata only. It exits on disable, cancellation, or stdin EOF.
export class SessionWorkerReader {
  constructor({timeoutSeconds = 30} = {}) {
    const base = GLib.getenv('CODEX_HOME')?.trim() ||
      GLib.build_filenamev([GLib.get_home_dir(), '.codex']);
    this.sessionsPath = GLib.build_filenamev([base, 'sessions']);
    const [modulePath] = GLib.filename_from_uri(import.meta.url);
    this._workerPath = Gio.File.new_for_path(modulePath).get_parent()
      .get_child('session-worker.js').get_path();
    this._timeoutSeconds = timeoutSeconds;
    this._worker = null;
    this._active = null;
    this._clearRequested = false;
    this._destroyed = false;
  }

  clearCache() {
    this._clearRequested = true;
  }

  _stop(worker) {
    if (!worker || worker.stopped)
      return;
    worker.stopped = true;
    if (worker === this._worker)
      this._worker = null;
    worker.process.force_exit();
    worker.process.wait_async(null, (source, result) => {
      try { source.wait_finish(result); } catch { /* Best-effort child cleanup. */ }
      worker.input.close_async(GLib.PRIORITY_DEFAULT, null, (stream, closed) => {
        try { stream.close_finish(closed); } catch { /* Already closed. */ }
      });
      worker.output.close_async(GLib.PRIORITY_DEFAULT, null, (stream, closed) => {
        try { stream.close_finish(closed); } catch { /* Already closed. */ }
      });
    });
  }

  destroy() {
    this._destroyed = true;
    this._active?.cancel();
    this._stop(this._worker);
  }

  async readLatest(parent = null) {
    if (this._destroyed || parent?.is_cancelled())
      throw new Error('Cancelled');
    if (this._active)
      throw new Error('Session worker read already in progress');

    const cancellable = new Gio.Cancellable();
    this._active = cancellable;
    let cancelId = 0;
    let timeoutId = 0;
    let timedOut = false;
    let worker = this._worker;
    try {
      cancelId = parent?.connect(() => {
        cancellable.cancel();
        // Do not depend on an I/O completion callback to kill a timed-out
        // child or allow the next refresh to start a replacement.
        this._stop(worker);
        if (this._active === cancellable)
          this._active = null;
      }) ?? 0;
      if (!worker) {
        const executable = GLib.find_program_in_path('gjs');
        if (!executable)
          throw new Error('gjs executable is required to read session quotas');
        const process = Gio.Subprocess.new([executable, '-m', this._workerPath],
          Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        worker = {
          process,
          input: process.get_stdin_pipe(),
          output: process.get_stdout_pipe(),
          stopped: false,
        };
        this._worker = worker;
      }
      timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._timeoutSeconds, () => {
        timeoutId = 0;
        timedOut = true;
        cancellable.cancel();
        this._stop(worker);
        return GLib.SOURCE_REMOVE;
      });
      const clearCache = this._clearRequested;
      this._clearRequested = false;
      await writeRequest(worker.input, {clearCache}, cancellable);
      const response = await readResponse(worker.output, cancellable);
      if (!response || typeof response !== 'object')
        throw new Error('Invalid session worker response');
      if (response.error)
        throw new Error(String(response.error).slice(0, 256));
      return quotaSummary(response.usage, this.sessionsPath);
    } catch (error) {
      this._stop(worker);
      if (timedOut)
        throw new Error(`Session worker read timed out after ${this._timeoutSeconds}s`);
      throw error;
    } finally {
      if (timeoutId)
        GLib.Source.remove(timeoutId);
      if (cancelId)
        parent.disconnect(cancelId);
      if (this._active === cancellable)
        this._active = null;
    }
  }
}
