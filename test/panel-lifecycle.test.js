import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {isLimitExpired} from '../lib/rate-limits.js';
import {isAutoRefreshPaused} from '../lib/refresh-schedule.js';

// Exercise the actual extension methods without loading a desktop session.
async function panel() {
  const counters = {created: 0, destroyed: 0, textWrites: 0, styleWrites: 0};
  let localDate = new Date(2026, 11, 1, 12);
  let elapsedMinutes = 0;
  class Label {
    constructor({text, style_class = ''}) {
      counters.created++;
      this._text = text;
      this.style_class = style_class;
    }
    get text() { return this._text; }
    set text(value) { counters.textWrites++; this._text = value; }
    set_style(value) { this.style = value; }
    set_style_class_name(value) { counters.styleWrites++; this.style_class = value; }
    add_style_class_name(value) { counters.styleWrites++; this.style_class += ` ${value}`; }
    remove_style_class_name(value) { counters.styleWrites++; this.style_class = this.style_class.replace(value, ''); }
    destroy() { counters.destroyed++; this.parent?.remove(this); }
  }
  class MenuItem {
    constructor(text) { counters.created++; this.label = new Label({text}); }
    destroy() { counters.destroyed++; this.parent?.remove(this); }
  }
  class Container {
    children = [];
    add_child(child) { this.addMenuItem(child, this.children.length); }
    addMenuItem(child, position = this.children.length) {
      this.children.splice(position, 0, child);
      child.parent = this;
    }
    remove(child) { this.children.splice(this.children.indexOf(child), 1); }
    get_children() { return this.children; }
  }
  const source = (await readFile(new URL('../extension.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\n/gm, '')
    .replace('export default class', 'globalThis.ExtensionUnderTest = class');
  const context = vm.createContext({
    Extension: class {}, St: {Label}, Clutter: {ActorAlign: {CENTER: 0}},
    PopupMenu: {PopupMenuItem: MenuItem, PopupSeparatorMenuItem: MenuItem},
    GLib: {get_monotonic_time: () => elapsedMinutes * 60 * 1_000_000},
    Date: class extends Date {
      constructor() { super(localDate.getTime()); }
    },
    isLimitExpired, isAutoRefreshPaused, console,
  });
  vm.runInContext(source, context);
  const extension = new context.ExtensionUnderTest();
  Object.assign(extension, {
    _usageBox: new Container(), _poolSection: new Container(),
    _panelLabels: [], _menuRows: [],
  });
  return {
    extension, counters,
    setClock(hour, minute, elapsed) {
      localDate = new Date(2026, 11, 1, hour, minute);
      elapsedMinutes = elapsed;
    },
  };
}

function usage(poolCount = 1) {
  return {pools: Array.from({length: poolCount}, (_, index) => ({
    id: index === 0 ? 'codex' : `pool-${index}`, name: index === 0 ? 'Codex' : `Pool ${index}`,
    observedAtMs: null,
    windows: ['fiveHour', 'weekly'].map(kind => ({
      kind, remainingPercent: 75, resetsAtMs: null, observedAtMs: null,
    })),
  }))};
}

test('2,000 unchanged panel refreshes reuse actors without text/style writes', async () => {
  const {extension, counters} = await panel();
  const snapshot = usage(2);
  extension._renderPools(snapshot);
  const baseline = {...counters};
  const panelActors = [...extension._panelLabels];
  const menuActors = extension._menuRows.map(entry => entry.row);
  for (let i = 0; i < 2000; i++)
    extension._renderPools(snapshot);
  assert.deepEqual(counters, baseline);
  assert.deepEqual(extension._panelLabels, panelActors);
  assert.deepEqual(extension._menuRows.map(entry => entry.row), menuActors);

  snapshot.pools[0].windows[0].remainingPercent = 20;
  extension._renderPools(snapshot);
  assert.equal(counters.created, baseline.created);
  assert.equal(counters.destroyed, baseline.destroyed);
  assert.equal(counters.textWrites - baseline.textWrites, 2);
  assert.match(extension._panelLabels[0].style_class, /critical/);
  assert.equal(extension._panelLabels[0].text, '5h 20%');
});

test('only structural changes add/remove actors, and stale limits reuse labels', async () => {
  const {extension, counters} = await panel();
  const snapshot = usage();
  extension._renderPools(snapshot);
  const first = extension._panelLabels[0];
  extension._renderPools(usage(2));
  const created = counters.created;
  extension._renderPools(snapshot);
  assert.equal(counters.created, created);
  assert.equal(extension._panelLabels[0], first);
  assert.equal(extension._usageBox.children.length, 3);
  assert.equal(extension._poolSection.children.length, 6);

  snapshot.pools[0].windows[0].resetsAtMs = 1;
  extension._renderPools(snapshot);
  assert.equal(counters.created, created);
  assert.equal(first.text, '5h --');
  extension._renderPools(null);
  const emptyCreated = counters.created;
  extension._renderPools(null);
  assert.equal(counters.created, emptyCreated);
  assert.equal(extension._usageBox.children.length, 1);
  assert.equal(extension._poolSection.children.length, 1);
});

test('local metadata cannot create unbounded panel/menu actors or long names', async () => {
  const {extension} = await panel();
  const snapshot = usage(100);
  for (const pool of snapshot.pools) {
    pool.name = 'x'.repeat(10000);
    pool.windows = Array(100).fill(pool.windows[0]);
  }
  extension._renderPools(snapshot);
  assert.ok(extension._panelLabels.length <= 47);
  assert.ok(extension._menuRows.length <= 55);
  assert.ok(extension._panelLabels.every(label => label.text.length <= 64));
  assert.ok(extension._menuRows.every(entry => !entry.row.label.text || entry.row.label.text.length <= 128));
});

test('automatic timer ticks do not queue immediate rescans behind a slow read', async () => {
  const {extension} = await panel();
  let cleared = 0;
  Object.assign(extension, {
    _reader: {clearCache() { cleared++; }}, _indicator: {}, _cancellable: {},
    _refreshInFlight: true, _refreshQueued: false,
  });
  for (let i = 0; i < 100; i++) extension._requestRefresh(false);
  assert.equal(extension._refreshQueued, false);
  extension._requestRefresh(true);
  assert.equal(extension._refreshQueued, true);
  assert.equal(cleared, 0);
});

test('automatic refresh respects each provider’s local pause window and the AGY interval', async () => {
  const {extension, setClock} = await panel();
  const settings = {
    'codex-pause-enabled': true, 'codex-pause-start': 1320, 'codex-pause-end': 510,
    'agy-pause-enabled': true, 'agy-pause-start': 1320, 'agy-pause-end': 510,
  };
  const reads = [];
  Object.assign(extension, {
    _settings: {
      get_boolean: key => settings[key], get_int: key => settings[key], get_enum: () => 14,
    },
    _indicator: {}, _cancellable: {}, _reader: {clearCache() {}},
    _lastAgyReadUs: -Infinity,
    _refresh({codex, agy}) { reads.push([codex, agy]); },
  });

  function refreshAt(hour, minute, elapsed, force = false) {
    setClock(hour, minute, elapsed);
    extension._requestRefresh(force);
    return reads.splice(0);
  }

  assert.deepEqual(refreshAt(3, 0, 0), [], 'starting during the pause reads neither provider');
  assert.deepEqual(refreshAt(8, 29, 329), []);
  assert.deepEqual(refreshAt(8, 30, 330), [[true, true]]);
  assert.deepEqual(refreshAt(8, 44, 344), [[true, false]]);
  assert.deepEqual(refreshAt(8, 45, 345), [[true, true]]);
  assert.deepEqual(refreshAt(22, 0, 1140), []);
  assert.deepEqual(refreshAt(22, 0, 1140, true), [[true, true]], 'manual refresh bypasses both schedules');

  settings['agy-pause-start'] = 1380;
  settings['agy-pause-end'] = 540;
  assert.deepEqual(refreshAt(22, 15, 1155), [[false, true]]);
  assert.deepEqual(refreshAt(8, 30, 1770), [[true, false]]);
  settings['agy-pause-start'] = 540;
  assert.deepEqual(refreshAt(8, 31, 1771), [[true, true]], 'matching start and end define an empty pause');
});

test('AGY shows percentage and amount buckets and marks expired amounts', async () => {
  const {extension} = await panel();
  const agyPool = (name, fields) => ({
    id: `agy:${name}`, name, observedAtMs: null,
    windows: [{sourceKind: 'agy-statusline', ...fields}],
  });
  const percentage = agyPool('AGY Gemini Weekly', {remainingPercent: 72.5});
  const amount = agyPool('AGY Credits', {remainingAmount: 12});
  extension._renderPools({pools: [percentage, amount]});
  assert.deepEqual([...extension._panelLabels].map(label => label.text), [
    'AGY Gemini Weekly', '73%', '|', 'AGY Credits', '12',
  ]);
  amount.windows[0].resetsAtMs = 1;
  extension._renderPools({pools: [percentage, amount]});
  assert.equal(extension._panelLabels.at(-1).text, '--');
  assert.match(extension._menuRows.at(-2).row.label.text, /reset passed/);
});

test('a read completing after disable/re-enable cannot touch the new UI or refresh state', async () => {
  const {extension, counters} = await panel();
  let complete;
  const oldReader = {readLatest: () => new Promise(resolve => { complete = resolve; })};
  Object.assign(extension, {
    _reader: oldReader, _indicator: {}, _cancellable: {is_cancelled: () => false},
  });
  const pending = extension._refresh();
  extension._reader = {};
  extension._cancellable = {is_cancelled: () => false};
  extension._refreshInFlight = true;
  const baseline = {...counters};
  complete(usage());
  await pending;
  assert.deepEqual(counters, baseline);
  assert.equal(extension._refreshInFlight, true);
});
