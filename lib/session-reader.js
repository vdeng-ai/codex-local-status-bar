import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {mergeSnapshots, parseRateLimitText} from './rate-limits.js';

const DEFAULT_RECENT_FILE_LIMIT = 20;
const ENUMERATOR_BATCH_SIZE = 64;
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_PENDING_CHARS = 1024 * 1024;
const FILE_ATTRIBUTES = [
  'standard::name',
  'standard::type',
  'standard::size',
  'id::file',
  'time::modified',
  'time::modified-usec',
].join(',');

function getSessionsPath() {
  const codexHome = GLib.getenv('CODEX_HOME');
  const base = codexHome && codexHome.trim()
    ? codexHome
    : GLib.build_filenamev([GLib.get_home_dir(), '.codex']);
  return GLib.build_filenamev([base, 'sessions']);
}

function mtimeMicroseconds(info) {
  const seconds = info.get_attribute_uint64('time::modified');
  const microseconds = info.get_attribute_uint32('time::modified-usec');
  return Number(seconds) * 1_000_000 + Number(microseconds);
}

function enumerateChildrenAsync(directory, cancellable = null) {
  return new Promise((resolve, reject) => {
    directory.enumerate_children_async(
      FILE_ATTRIBUTES,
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
          // A later refresh can retry any directory that failed to close.
        }
        resolve();
      },
    );
  });
}

function openReadAsync(file, cancellable) {
  return new Promise((resolve, reject) => {
    file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
      try { resolve(source.read_finish(result)); } catch (error) { reject(error); }
    });
  });
}

function readBytesAsync(stream, cancellable) {
  return new Promise((resolve, reject) => {
    stream.read_bytes_async(READ_CHUNK_BYTES, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
      try { resolve(source.read_bytes_finish(result)); } catch (error) { reject(error); }
    });
  });
}

function closeStreamAsync(stream) {
  return new Promise(resolve => {
    stream.close_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
      try { source.close_finish(result); } catch { /* Best-effort cleanup. */ }
      resolve();
    });
  });
}

function yieldMainLoop(cancellable) {
  return new Promise((resolve, reject) => {
    // Shell redraw sources can stay ready at a higher priority than idle
    // work. Use a short default-priority timer so reads yield without waiting
    // indefinitely for the desktop to become idle.
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, () => {
      if (cancellable?.is_cancelled())
        reject(new Error('Cancelled'));
      else
        resolve();
      return GLib.SOURCE_REMOVE;
    });
  });
}

// Directory watches invalidate metadata only when something changes. If a
// watch cannot be registered, that directory is enumerated on every refresh.
class DirectoryIndex {
  constructor() {
    this._directories = new Map();
    this.scannedDirectories = 0;
  }

  clear() {
    for (const entry of this._directories.values())
      entry.monitor?.cancel();
    this._directories.clear();
  }

  async read(directory, cancellable) {
    const path = directory.get_path();
    let entry = this._directories.get(path);
    if (!entry) {
      entry = {dirty: true, infos: [], monitor: null};
      try {
        entry.monitor = directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        entry.monitor.connect('changed', () => { entry.dirty = true; });
      } catch {
        // Polling remains available on filesystems without directory watches.
      }
      this._directories.set(path, entry);
    }
    if (entry.monitor && !entry.dirty)
      return entry.infos;

    // Clear before awaiting so an event during enumeration stays dirty.
    entry.dirty = false;
    let enumerator = null;
    const infos = [];
    try {
      enumerator = await enumerateChildrenAsync(directory, cancellable);
      this.scannedDirectories += 1;
      while (true) {
        const batch = await nextFilesAsync(enumerator, ENUMERATOR_BATCH_SIZE, cancellable);
        if (!batch?.length)
          break;
        infos.push(...batch);
      }
      entry.infos = infos;
      return infos;
    } catch (error) {
      entry.dirty = true;
      throw error;
    } finally {
      if (enumerator)
        await closeEnumeratorAsync(enumerator, null);
    }
  }

  prune(seen) {
    for (const [path, entry] of this._directories) {
      if (!seen.has(path)) {
        entry.monitor?.cancel();
        this._directories.delete(path);
      }
    }
  }
}

async function walkJsonlFiles(root, index, cancellable = null) {
  const files = [];
  const stack = [root];
  const seen = new Set();
  index.scannedDirectories = 0;
  await yieldMainLoop(cancellable);

  while (stack.length > 0) {
    if (cancellable?.is_cancelled())
      throw new Error('Cancelled');
    const directory = stack.pop();
    seen.add(directory.get_path());
    try {
      const infos = await index.read(directory, cancellable);
      for (const info of infos) {
        const name = info.get_name();
        const child = directory.get_child(name);
        const type = info.get_file_type();
        if (type === Gio.FileType.DIRECTORY) {
          stack.push(child);
        } else if (type === Gio.FileType.REGULAR && name.endsWith('.jsonl')) {
          files.push({
            file: child, path: child.get_path(),
            fileId: info.get_attribute_string('id::file'),
            mtimeUs: mtimeMicroseconds(info), size: Number(info.get_size()),
          });
        }
      }
    } catch (error) {
      if (cancellable?.is_cancelled() ||
          error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
        throw error;
      if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
        throw error;
    }
  }
  index.prune(seen);
  return files;
}

function consumeText(parsed, text, observedAtMs) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const complete = i < lines.length - 1;
    if (!parsed.skipping) {
      if (parsed.pending.length + lines[i].length > MAX_PENDING_CHARS) {
        parsed.pending = '';
        parsed.skipping = true;
      } else {
        parsed.pending += lines[i];
      }
    }
    if (complete) {
      if (!parsed.skipping)
        parsed.baseSnapshot = mergeSnapshots(parsed.baseSnapshot,
          parseRateLimitText(parsed.pending, observedAtMs));
      parsed.pending = '';
      parsed.skipping = false;
    }
  }
}

function decodeChunk(parsed, data) {
  // GJS 1.80 has no TextDecoder stream option. Carry at most three trailing
  // bytes so multibyte characters split across reads/appends remain intact.
  const bytes = new Uint8Array(parsed.undecoded.length + data.length);
  bytes.set(parsed.undecoded);
  bytes.set(data, parsed.undecoded.length);
  let start = bytes.length - 1;
  while (start > 0 && (bytes[start] & 0xc0) === 0x80)
    start--;
  const lead = bytes[start];
  const expected = lead >= 0xc2 && lead <= 0xdf ? 2
    : lead >= 0xe0 && lead <= 0xef ? 3
      : lead >= 0xf0 && lead <= 0xf4 ? 4 : 1;
  const end = bytes.length - start < expected ? start : bytes.length;
  parsed.undecoded = bytes.slice(end);
  return parsed.decoder.decode(bytes.subarray(0, end));
}

async function readSnapshot(item, cached, cancellable) {
  const canAppend = cached && cached.fileId === item.fileId && item.size > cached.offset;
  const parsed = canAppend ? cached : {
    fileId: item.fileId, offset: 0, pending: '', skipping: false,
    decoder: new TextDecoder('utf-8'), undecoded: new Uint8Array(0), baseSnapshot: null,
  };
  const stream = await openReadAsync(item.file, cancellable);
  let readBytes = 0;
  const observedAtMs = Math.floor(item.mtimeUs / 1000);
  try {
    // Seeking a regular file changes its offset; all disk reads stay async.
    if (parsed.offset)
      stream.seek(parsed.offset, GLib.SeekType.SET, cancellable);
    while (true) {
      const bytes = await readBytesAsync(stream, cancellable);
      const data = bytes.get_data();
      if (!data?.length)
        break;
      parsed.offset += data.length;
      readBytes += data.length;
      consumeText(parsed, decodeChunk(parsed, data), observedAtMs);
      await yieldMainLoop(cancellable);
    }
    parsed.cacheKey = `${item.mtimeUs}:${item.size}`;
    parsed.snapshot = mergeSnapshots(parsed.baseSnapshot,
      parsed.skipping ? null : parseRateLimitText(parsed.pending, observedAtMs));
    return {parsed, readBytes};
  } finally {
    await closeStreamAsync(stream);
  }
}

export class SessionUsageReader {
  constructor({recentFileLimit = DEFAULT_RECENT_FILE_LIMIT} = {}) {
    this.sessionsPath = getSessionsPath();
    this._recentFileLimit = recentFileLimit;
    this._cache = new Map();
    this._index = new DirectoryIndex();
  }

  clearCache() {
    this._cache.clear();
    this._index.clear();
  }

  destroy() {
    this.clearCache();
  }

  async readLatest(cancellable = null) {
    const root = Gio.File.new_for_path(this.sessionsPath);
    const recent = (await walkJsonlFiles(root, this._index, cancellable))
      .sort((a, b) => b.mtimeUs - a.mtimeUs)
      .slice(0, this._recentFileLimit);

    const activePaths = new Set();
    let merged = null;
    let inspectedFiles = 0;
    let readBytes = 0;

    for (const item of recent) {
      activePaths.add(item.path);
      inspectedFiles += 1;
      const cacheKey = `${item.mtimeUs}:${item.size}`;
      let parsed = this._cache.get(item.path);

      if (!parsed || parsed.cacheKey !== cacheKey) {
        try {
          const result = await readSnapshot(item, parsed, cancellable);
          parsed = result.parsed;
          readBytes += result.readBytes;
          this._cache.set(item.path, parsed);
        } catch (error) {
          // Incremental decoder state is no longer reliable after a failed read.
          this._cache.delete(item.path);
          throw error;
        }
      }

      merged = mergeSnapshots(merged, parsed.snapshot);

      // File mtime includes unrelated transcript writes. Inspect every recent
      // candidate and choose quota windows by their event timestamps.
    }

    for (const path of this._cache.keys()) {
      if (!activePaths.has(path))
        this._cache.delete(path);
    }

    return {
      sessionsPath: this.sessionsPath,
      scannedFiles: inspectedFiles,
      scannedDirectories: this._index.scannedDirectories,
      readBytes,
      fiveHour: merged?.fiveHour ?? null,
      weekly: merged?.weekly ?? null,
      observedAtMs: merged?.observedAtMs ?? null,
    };
  }
}
