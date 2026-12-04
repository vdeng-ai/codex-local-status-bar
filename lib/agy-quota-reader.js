import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function agyQuotaFile() {
  return Gio.File.new_for_path(GLib.build_filenamev([
    GLib.get_user_cache_dir(), 'codex-local-status-bar', 'agy-quota.json',
  ]));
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

    const {buckets, observedAtMs} = snapshot;
    return buckets.map(({id, remainingPercent, remainingAmount, resetsAtMs}) => {
      const name = id.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
      const window = {remainingPercent, remainingAmount, resetsAtMs, observedAtMs};
      return {id: `agy:${id}`, name: `AGY ${name}`, primary: window, windows: [window], observedAtMs};
    });
  }
}
