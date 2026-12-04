import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {agyQuotaFile} from './agy-quota-reader.js';

const [, bytes] = Gio.File.new_for_path('/dev/stdin').load_contents(null);
const {quota} = JSON.parse(new TextDecoder().decode(bytes));
const observedAtMs = Date.now();
const quotaEntries = Object.entries(quota ?? {});
const buckets = [];

for (const [id, bucket] of quotaEntries) {
  if (bucket.disabled)
    continue;

  const remainingPercent = Number.isFinite(bucket.remaining_fraction)
    ? 100 * bucket.remaining_fraction : null;
  const remainingAmount = Number.isFinite(bucket.remaining_amount) ? bucket.remaining_amount : null;
  if (remainingPercent === null && remainingAmount === null)
    continue;

  const resetTime = Date.parse(bucket.reset_time);
  const relativeReset = Number.isFinite(bucket.reset_in_seconds)
    ? observedAtMs + 1000 * bucket.reset_in_seconds : null;
  const resetsAtMs = Number.isFinite(resetTime) ? resetTime : relativeReset;
  buckets.push({id, remainingPercent, remainingAmount, resetsAtMs});
}

if (quotaEntries.length) {
  const file = agyQuotaFile();
  GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
  file.replace_contents(JSON.stringify({observedAtMs, buckets}), null, false, Gio.FileCreateFlags.PRIVATE, null);
}
