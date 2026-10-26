import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix?version=2.0';
import GLib from 'gi://GLib';

import {SessionUsageReader} from './session-reader.js';

const reader = new SessionUsageReader();
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0})});
const output = new GioUnix.OutputStream({fd: 1});
const loop = new GLib.MainLoop(null, false);

async function serve() {
  try {
    while (true) {
      const line = await new Promise((resolve, reject) => {
        input.read_line_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
          try { resolve(source.read_line_finish_utf8(result)[0]); } catch (error) { reject(error); }
        });
      });
      if (line === null)
        break;
      let response;
      try {
        if (JSON.parse(line).clearCache)
          reader.clearCache();
        response = {usage: await reader.readLatest()};
      } catch (error) {
        response = {error: error.message};
      }
      await new Promise((resolve, reject) => {
        output.write_all_async(new TextEncoder().encode(`${JSON.stringify(response)}\n`),
          GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try { source.write_all_finish(result); resolve(); } catch (error) { reject(error); }
          });
      });
    }
  } finally {
    reader.destroy();
  }
}

serve().catch(error => printerr(`Session quota worker failed: ${error.message}`))
  .finally(() => loop.quit());
loop.run();
