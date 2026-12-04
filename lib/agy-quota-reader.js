import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function agyQuotaFile() {
  return Gio.File.new_for_path(GLib.build_filenamev([
    GLib.get_user_cache_dir(), 'codex-local-status-bar', 'agy-quota.json',
  ]));
}

const WINDOW_ORDER = {fiveHour: 0, weekly: 1};

function parseAgyBucketId(id) {
  const trimmed = String(id ?? '').trim();
  const match = /^(?:(.+?)[-_])?(5h|five[-_]?hour|weekly|7d)$/i.exec(trimmed);
  if (!match)
    return {groupId: trimmed, kind: null};

  const windowToken = match[2].toLowerCase();
  const kind = windowToken === '5h' || windowToken.startsWith('five') ? 'fiveHour' : 'weekly';
  return {groupId: match[1] ?? '', kind};
}

function formatAgyPoolName(groupId) {
  if (!groupId)
    return 'AGY';
  const label = groupId.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
  return `AGY ${label}`;
}

export function groupAgyBuckets(buckets, observedAtMs) {
  const groups = new Map();

  for (const {id, remainingPercent, remainingAmount, resetsAtMs} of buckets ?? []) {
    const {groupId, kind} = parseAgyBucketId(id);
    const poolId = groupId ? `agy:${groupId}` : 'agy';
    let group = groups.get(poolId);
    if (!group) {
      group = {
        id: poolId,
        name: formatAgyPoolName(groupId),
        windows: [],
        observedAtMs,
      };
      groups.set(poolId, group);
    }
    group.windows.push({kind, remainingPercent, remainingAmount, resetsAtMs, observedAtMs});
  }

  return [...groups.values()].map(group => {
    const windows = [...group.windows].sort(
      (a, b) => (WINDOW_ORDER[a.kind] ?? 2) - (WINDOW_ORDER[b.kind] ?? 2)
    );
    return {
      ...group,
      primary: windows[0] ?? null,
      secondary: windows[1] ?? null,
      windows,
    };
  });
}

export class AgyQuotaReader {
  async readLatest(cancellable) {
    const snapshot = await new Promise((resolve, reject) => {
      agyQuotaFile().load_contents_async(cancellable, (source, result) => {
        try {
          const [, bytes] = source.load_contents_finish(result);
          resolve(JSON.parse(new TextDecoder().decode(bytes)));
        } catch (error) {
          if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            resolve(null);
          else
            reject(error);
        }
      });
    });
    if (!snapshot)
      return [];

    return groupAgyBuckets(snapshot.buckets, snapshot.observedAtMs);
  }
}
