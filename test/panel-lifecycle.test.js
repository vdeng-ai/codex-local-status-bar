import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {isLimitExpired} from '../lib/rate-limits.js';
import {isAutoRefreshPaused} from '../lib/refresh-schedule.js';

// Exercise the actual extension methods without loading a desktop session.
async function panel({usageData = null, rotatePools = true, rotationInterval = 5} = {}) {
  const counters = {
    created: 0,
    destroyed: 0,
    textWrites: 0,
    styleWrites: 0,
    timersAdded: 0,
    timersRemoved: 0,
    signalsConnected: 0,
    signalsDisconnected: 0,
  };
  let nextTimerId = 1;
  let nextSignalId = 1;
  let localDate = new Date(2026, 11, 1, 12);
  let elapsedMinutes = 0;
  const activeTimers = new Map();

  class SignalEmitter {
    constructor() {
      this._signals = new Map();
    }
    connect(name, handler) {
      const id = nextSignalId++;
      counters.signalsConnected++;
      this._signals.set(id, {name, handler});
      return id;
    }
    disconnect(id) {
      if (this._signals.delete(id))
        counters.signalsDisconnected++;
    }
    emit(name, ...args) {
      let result;
      for (const entry of this._signals.values()) {
        if (entry.name === name)
          result = entry.handler(this, ...args);
      }
      return result;
    }
    connectedNames() {
      return [...this._signals.values()].map(entry => entry.name);
    }
    signalCount() {
      return this._signals.size;
    }
  }

  class Actor extends SignalEmitter {
    constructor({style_class = '', style = ''} = {}) {
      super();
      this.style_class = style_class;
      this.style = style;
      this.visible = true;
      this.children = [];
      this.parent = null;
    }
    add_child(child) {
      this.children.push(child);
      child.parent = this;
    }
    insert_child_below(child, sibling) {
      const idx = this.children.indexOf(sibling);
      if (idx >= 0)
        this.children.splice(idx, 0, child);
      else
        this.children.push(child);
      child.parent = this;
    }
    remove(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0)
        this.children.splice(idx, 1);
    }
    get_children() {
      return this.children;
    }
    contains(actor) {
      let current = actor;
      while (current) {
        if (current === this)
          return true;
        current = current.parent ?? null;
      }
      return false;
    }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    set_style(value) { this.style = value; }
    destroy() {
      for (const child of [...this.children])
        child.destroy?.();
      this.parent?.remove(this);
    }
  }

  class Label extends Actor {
    constructor({text = '', style_class = ''} = {}) {
      super({style_class});
      counters.created++;
      this._text = text;
    }
    get text() { return this._text; }
    set text(value) { counters.textWrites++; this._text = value; }
    set_style_class_name(value) { counters.styleWrites++; this.style_class = value; }
    add_style_class_name(value) { counters.styleWrites++; this.style_class += ` ${value}`; }
    remove_style_class_name(value) { counters.styleWrites++; this.style_class = this.style_class.replace(value, ''); }
    destroy() {
      counters.destroyed++;
      this.parent?.remove(this);
    }
  }

  class Widget extends Actor {
    constructor(params = {}) {
      super(params);
      counters.created++;
    }
    set_style(value) {
      counters.styleWrites++;
      super.set_style(value);
    }
    destroy() {
      counters.destroyed++;
      super.destroy();
    }
  }

  class MenuItem extends Actor {
    constructor(text = '') {
      super();
      counters.created++;
      this.label = new Label({text});
      this.add_child(this.label);
    }
    destroy() {
      counters.destroyed++;
      super.destroy();
    }
  }

  class Container extends Actor {
    addMenuItem(child, position = this.children.length) {
      this.children.splice(position, 0, child);
      child.parent = this;
    }
  }

  class PopupMenuMock extends Container {
    addAction() {}
  }

  class PanelButtonMock extends Actor {
    constructor() {
      super();
      this.menu = new PopupMenuMock();
    }
    destroy() {
      this.menu.destroy();
      super.destroy();
    }
  }

  class FakeSettings extends SignalEmitter {
    constructor() {
      super();
      this.values = {
        'panel-position': 1,
        'refresh-interval': 30,
        'font-size': 14,
        'rotate-pools': rotatePools,
        'rotation-interval': rotationInterval,
        'codex-pause-enabled': false,
        'codex-pause-start': 1320,
        'codex-pause-end': 510,
        'agy-pause-enabled': false,
        'agy-pause-start': 1320,
        'agy-pause-end': 510,
      };
    }
    get_boolean(key) { return Boolean(this.values[key]); }
    set_boolean(key, value) {
      this.values[key] = Boolean(value);
      this.emit(`changed::${key}`);
    }
    get_int(key) { return this.values[key]; }
    set_int(key, value) {
      this.values[key] = value;
      this.emit(`changed::${key}`);
    }
    get_enum(key) { return this.values[key]; }
    set_enum(key, value) {
      this.values[key] = value;
      this.emit(`changed::${key}`);
    }
  }

  const Main = {
    panel: {
      statusArea: {},
      addToStatusArea(uuid, indicator) {
        this.statusArea[uuid] = indicator;
      },
    },
  };

  const GLib = {
    PRIORITY_DEFAULT: 0,
    SOURCE_CONTINUE: true,
    get_monotonic_time: () => elapsedMinutes * 60 * 1_000_000,
    timeout_add_seconds(_priority, seconds, callback) {
      const id = nextTimerId++;
      counters.timersAdded++;
      activeTimers.set(id, {seconds, callback});
      return id;
    },
    Source: {
      remove(id) {
        if (activeTimers.delete(id))
          counters.timersRemoved++;
      },
    },
  };

  class FakeCancellable {
    constructor() { this._cancelled = false; }
    cancel() { this._cancelled = true; }
    is_cancelled() { return this._cancelled; }
  }

  class FakeReader {
    clearCache() {}
    destroy() {}
    async readLatest() {
      return usageData ?? {
        pools: [],
        observedAtMs: null,
        sources: [],
        sourceKind: 'empty',
        scannedFiles: 0,
        readState: 'ok',
      };
    }
  }

  class BaseExtension {
    constructor() {
      this.uuid = 'codex-local-status-bar@vdeng-ai.github.io';
      this.path = '/tmp/ext';
      this._fakeSettings = new FakeSettings();
    }
    getSettings() { return this._fakeSettings; }
    openPreferences() {}
  }

  const source = (await readFile(new URL('../extension.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\n/gm, '')
    .replace('export default class', 'globalThis.ExtensionUnderTest = class');
  const context = vm.createContext({
    Extension: BaseExtension,
    Gio: {Cancellable: FakeCancellable},
    GLib,
    Date: class extends Date {
      constructor(...args) {
        if (args.length === 0)
          super(localDate.getTime());
        else
          super(...args);
      }
    },
    St: {Label, BoxLayout: Container, Widget},
    Clutter: {ActorAlign: {CENTER: 0}, EVENT_PROPAGATE: false},
    Main,
    PanelMenu: {Button: PanelButtonMock},
    PopupMenu: {
      PopupMenuItem: MenuItem,
      PopupSeparatorMenuItem: MenuItem,
      PopupMenuSection: Container,
    },
    LocalUsageReader: FakeReader,
    isLimitExpired,
    isAutoRefreshPaused,
    console,
  });
  vm.runInContext(source, context);
  const extension = new context.ExtensionUnderTest();
  Object.assign(extension, {
    _usageBox: new Container(),
    _poolSection: new Container(),
    _panelLabels: [],
    _menuRows: [],
  });
  return {
    extension,
    counters,
    activeTimers,
    Main,
    settings: extension.getSettings(),
    setClock(hour, minute, elapsed) {
      localDate = new Date(2026, 11, 1, hour, minute);
      elapsedMinutes = elapsed;
    },
    visibleTexts() {
      return extension._usageBox.get_children()
        .filter(label => label.visible)
        .map(label => label.text);
    },
    triggerRotationTick(ext = extension) {
      const entry = activeTimers.get(ext._rotationTimerId);
      assert.ok(entry, 'expected an active rotation timer');
      return entry.callback();
    },
  };
}

function usage(poolCount = 1) {
  return {pools: Array.from({length: poolCount}, (_, index) => ({
    id: index === 0 ? 'codex' : `pool-${index}`,
    name: index === 0 ? 'Codex' : `Pool ${index}`,
    observedAtMs: null,
    windows: ['fiveHour', 'weekly'].map(kind => ({
      kind, remainingPercent: 75, resetsAtMs: null, observedAtMs: null,
    })),
  }))};
}

function multiPoolSnapshot() {
  const now = Date.now();
  return {
    observedAtMs: now,
    sources: ['local-response-log', 'agy-statusline'],
    sourceKind: 'local-response-log',
    scannedFiles: 0,
    readState: 'ok',
    pools: [
      {
        id: 'codex',
        name: 'Codex',
        observedAtMs: now,
        windows: [
          {kind: 'fiveHour', remainingPercent: 75, resetsAtMs: null, observedAtMs: now},
          {kind: 'weekly', remainingPercent: 60, resetsAtMs: null, observedAtMs: now},
        ],
      },
      {
        id: 'agy:AGY Gemini Weekly',
        name: 'AGY Gemini Weekly',
        observedAtMs: now,
        windows: [
          {sourceKind: 'agy-statusline', remainingPercent: 72.5, resetsAtMs: null, observedAtMs: now},
        ],
      },
      {
        id: 'agy:AGY Credits',
        name: 'AGY Credits',
        observedAtMs: now,
        windows: [
          {sourceKind: 'agy-statusline', remainingAmount: 12, resetsAtMs: null, observedAtMs: now},
        ],
      },
    ],
  };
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
  assert.equal(extension._panelLabels[0].text, 'Codex');
  assert.match(extension._panelLabels[1].style_class, /critical/);
  assert.equal(extension._panelLabels[1].text, '5h 20%');
});

test('only structural changes add/hide actors, and stale limits reuse labels', async () => {
  const {extension, counters, visibleTexts} = await panel();
  const snapshot = usage();
  extension._renderPools(snapshot);
  const first = extension._panelLabels[0];
  extension._renderPools(usage(2));
  const created = counters.created;
  extension._renderPools(snapshot);
  assert.equal(counters.created, created);
  assert.equal(extension._panelLabels[0], first);
  assert.deepEqual(visibleTexts(), ['5h 75%', '/', '7d 75%']);
  assert.equal(extension._poolSection.children.length, 6);

  snapshot.pools[0].windows[0].resetsAtMs = 1;
  extension._renderPools(snapshot);
  assert.equal(counters.created, created);
  assert.equal(first.text, '5h --');
  extension._renderPools(null);
  const emptyCreated = counters.created;
  extension._renderPools(null);
  assert.equal(counters.created, emptyCreated);
  assert.deepEqual(visibleTexts(), ['5h -- / 7d --']);
  assert.equal(extension._poolSection.children.length, 1);
});

test('local metadata cannot create unbounded panel/menu actors or long names', async () => {
  const {extension, settings} = await panel({rotatePools: false});
  extension._settings = settings;
  const snapshot = usage(100);
  for (const poolEntry of snapshot.pools) {
    poolEntry.name = 'x'.repeat(10000);
    poolEntry.windows = Array(100).fill(poolEntry.windows[0]);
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
  const {extension, settings, visibleTexts} = await panel({rotatePools: false});
  extension._settings = settings;
  const agyPool = (name, fields) => ({
    id: `agy:${name}`, name, observedAtMs: null,
    windows: [{sourceKind: 'agy-statusline', ...fields}],
  });
  const percentage = agyPool('AGY Gemini Weekly', {remainingPercent: 72.5});
  const amount = agyPool('AGY Credits', {remainingAmount: 12});
  extension._renderPools({pools: [percentage, amount]});
  assert.deepEqual(visibleTexts(), [
    'AGY Gemini Weekly', '73%', '|', 'AGY Credits', '12',
  ]);
  amount.windows[0].resetsAtMs = 1;
  extension._renderPools({pools: [percentage, amount]});
  assert.equal(visibleTexts().at(-1), '--');
  assert.match(extension._menuRows.at(-2).row.label.text, /reset passed/);

  // Single AGY pool preserves its unpaged display.
  extension._renderPools({pools: [percentage]});
  assert.deepEqual(visibleTexts(), ['AGY Gemini Weekly', '73%']);

  // Grouped AGY 5h + weekly pool shows both window prefixes in panel and popup.
  const groupedAgy = {
    id: 'agy:gemini',
    name: 'AGY Gemini',
    observedAtMs: null,
    windows: [
      {sourceKind: 'agy-statusline', kind: 'fiveHour', remainingPercent: 78},
      {sourceKind: 'agy-statusline', kind: 'weekly', remainingPercent: 41},
    ],
  };
  extension._renderPools({pools: [groupedAgy]});
  assert.deepEqual(visibleTexts(), ['AGY Gemini', '5h 78%', '/', '7d 41%']);
  assert.match(extension._menuRows[1].row.label.text, /^5h: 78% left/);
  assert.match(extension._menuRows[2].row.label.text, /^7d: 41% left/);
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

test('multi-pool rotation cycles with Codex prefix, AGY formatting, page indicator, and full popup menu', async () => {
  const snapshot = multiPoolSnapshot();
  const {extension, activeTimers, visibleTexts, triggerRotationTick} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(extension._rotationTimerId > 0);
  assert.equal(activeTimers.get(extension._rotationTimerId).seconds, 5);
  assert.deepEqual(visibleTexts(), ['Codex', '5h 75%', '/', '7d 60%', '1/3']);
  assert.equal(extension._panelLabels[4].style_class, 'codex-local-pool-page');
  assert.ok(extension._menuRows.some(
    entry => entry.row.label.text === 'Codex' && entry.iconName === 'codex.svg' && entry.iconWidget?.visible));
  assert.ok(extension._menuRows.some(
    entry => entry.row.label.text === 'Gemini Weekly' && entry.iconName === 'agy.svg' && entry.iconWidget?.visible));
  assert.ok(extension._menuRows.some(
    entry => entry.row.label.text === 'Credits' && entry.iconName === 'agy.svg' && entry.iconWidget?.visible));

  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['AGY Gemini Weekly', '73%', '2/3']);

  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['AGY Credits', '12', '3/3']);

  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['Codex', '5h 75%', '/', '7d 60%', '1/3']);

  extension.disable();
});

test('single-pool display is unchanged with no Codex prefix, page indicator, or rotation timer', async () => {
  const snapshot = multiPoolSnapshot();
  snapshot.pools = [snapshot.pools[0]];
  const {extension, visibleTexts} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(extension._rotationTimerId, 0);
  assert.deepEqual(visibleTexts(), ['5h 75%', '/', '7d 60%']);

  extension.disable();
});

test('rotate-pools=false restores side-by-side display and live rotation-interval updates timer', async () => {
  const snapshot = multiPoolSnapshot();
  const {extension, settings, activeTimers, visibleTexts} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  settings.set_enum('rotation-interval', 3);
  assert.ok(extension._rotationTimerId > 0);
  assert.equal(activeTimers.get(extension._rotationTimerId).seconds, 3);

  settings.set_boolean('rotate-pools', false);
  assert.equal(extension._rotationTimerId, 0);
  assert.deepEqual(visibleTexts(), [
    '5h 75%', '/', '7d 60%', '|', 'AGY Gemini Weekly', '73%', '|', 'AGY Credits', '12',
  ]);

  settings.set_boolean('rotate-pools', true);
  assert.ok(extension._rotationTimerId > 0);
  assert.equal(activeTimers.get(extension._rotationTimerId).seconds, 3);
  assert.deepEqual(visibleTexts(), ['Codex', '5h 75%', '/', '7d 60%', '1/3']);

  extension.disable();
});

test('hover and popup-menu open pause and resume rotation without intercepting scroll-event', async () => {
  const snapshot = multiPoolSnapshot();
  const {extension} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(!extension._indicator.connectedNames().includes('scroll-event'));
  assert.ok(extension._rotationTimerId > 0);

  // Child crossing inside the indicator must not clear hover state.
  extension._indicator.emit('enter-event');
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.emit('leave-event', {get_related: () => extension._usageBox});
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.emit('leave-event', {get_related: () => null});
  assert.ok(extension._rotationTimerId > 0);

  // Hover -> open menu -> leave indicator (pointer moved into popup) -> close menu.
  extension._indicator.emit('enter-event');
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.menu.emit('open-state-changed', true);
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.emit('leave-event');
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.menu.emit('open-state-changed', false);
  assert.ok(extension._rotationTimerId > 0);

  // Open menu -> hover while open -> close menu while still hovered -> leave indicator.
  extension._indicator.menu.emit('open-state-changed', true);
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.emit('enter-event');
  extension._indicator.menu.emit('open-state-changed', false);
  assert.equal(extension._rotationTimerId, 0);
  extension._indicator.emit('leave-event');
  assert.ok(extension._rotationTimerId > 0);

  extension.disable();
});

test('data refreshes keep active pool stable by id and recover when active pool disappears', async () => {
  const snapshot = multiPoolSnapshot();
  const {extension, visibleTexts, triggerRotationTick} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['AGY Gemini Weekly', '73%', '2/3']);

  // Refreshed values keep AGY Gemini Weekly visible rather than snapping back to index 0.
  const refreshed = multiPoolSnapshot();
  refreshed.pools[0].windows[0].remainingPercent = 42;
  refreshed.pools[1].windows[0].remainingPercent = 88;
  extension._renderPools(refreshed);
  assert.deepEqual(visibleTexts(), ['AGY Gemini Weekly', '88%', '2/3']);

  // Leading pool removed: AGY Gemini Weekly shifts to index 0 but stays active.
  const shifted = multiPoolSnapshot();
  shifted.pools.shift();
  extension._renderPools(shifted);
  assert.deepEqual(visibleTexts(), ['AGY Gemini Weekly', '73%', '1/2']);

  // Active pool removed: falls back cleanly to clamped index.
  const withoutWeekly = multiPoolSnapshot();
  withoutWeekly.pools = [withoutWeekly.pools[0], withoutWeekly.pools[2]];
  extension._renderPools(withoutWeekly);
  assert.deepEqual(visibleTexts(), ['Codex', '5h 75%', '/', '7d 60%', '1/2']);

  // Advance to index 1 (AGY Credits), then remove AGY Credits -> falls back to Codex single-pool mode.
  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['AGY Credits', '12', '2/2']);
  const codexOnly = multiPoolSnapshot();
  codexOnly.pools = [codexOnly.pools[0]];
  extension._renderPools(codexOnly);
  assert.deepEqual(visibleTexts(), ['5h 75%', '/', '7d 60%']);
  assert.equal(extension._rotationTimerId, 0);

  extension.disable();
});

test('2,000 rotation ticks starting on a shorter page create and destroy zero actors from tick 1', async () => {
  const snapshot = multiPoolSnapshot();
  // Put the shorter 3-label AGY pool first, followed by the 5-label Codex pool.
  snapshot.pools = [snapshot.pools[2], snapshot.pools[0], snapshot.pools[1]];
  const {extension, counters, visibleTexts, triggerRotationTick} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  // Before any rotation tick, all 5 slots (including 2 hidden) are pre-allocated with font size.
  assert.deepEqual(visibleTexts(), ['AGY Credits', '12', '1/3']);
  assert.equal(extension._panelLabels.length, 5);
  assert.ok(extension._panelLabels.every(label => label.style === 'font-size: 14px;'));
  const baseline = {...counters};

  // First tick transitions from 3 labels to 5 labels without allocating any actor.
  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['Codex', '5h 75%', '/', '7d 60%', '2/3']);
  assert.equal(counters.created, baseline.created);
  assert.equal(counters.destroyed, baseline.destroyed);

  for (let i = 1; i < 2000; i++)
    triggerRotationTick();

  assert.equal(counters.created, baseline.created);
  assert.equal(counters.destroyed, baseline.destroyed);

  extension.disable();
});

test('live font-size change updates hidden pre-allocated and pooled labels immediately', async () => {
  const snapshot = multiPoolSnapshot();
  // Start on shorter 3-label pool so 2 pre-allocated labels are hidden right away.
  snapshot.pools = [snapshot.pools[2], snapshot.pools[0], snapshot.pools[1]];
  const {extension, settings, visibleTexts, triggerRotationTick} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(visibleTexts(), ['AGY Credits', '12', '1/3']);
  assert.equal(extension._panelLabels.length, 5);
  assert.equal(extension._panelLabels[3].visible, false);
  assert.equal(extension._panelLabels[4].visible, false);

  settings.set_enum('font-size', 22);
  assert.ok(extension._panelLabels.every(label => label.style === 'font-size: 22px;'));

  triggerRotationTick();
  assert.deepEqual(visibleTexts(), ['Codex', '5h 75%', '/', '7d 60%', '2/3']);
  assert.ok(extension._panelLabels.every(label => label.style === 'font-size: 22px;'));

  extension.disable();
});

test('clean timer and signal teardown on _destroyIndicator and disable', async () => {
  const snapshot = multiPoolSnapshot();
  const {extension, activeTimers, Main, settings} = await panel({usageData: snapshot});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  const firstIndicator = extension._indicator;
  const firstMenu = firstIndicator.menu;
  assert.equal(activeTimers.size, 2);
  assert.equal(firstIndicator.signalCount(), 2);
  assert.equal(firstMenu.signalCount(), 1);
  assert.equal(settings.signalCount(), 5);

  extension._destroyIndicator();
  assert.equal(extension._rotationTimerId, 0);
  assert.equal(activeTimers.size, 1);
  assert.equal(firstIndicator.signalCount(), 0);
  assert.equal(firstMenu.signalCount(), 0);
  assert.equal(Main.panel.statusArea[extension.uuid], null);

  extension._rebuildIndicator();
  await new Promise(resolve => setImmediate(resolve));
  const secondIndicator = extension._indicator;
  const secondMenu = secondIndicator.menu;
  assert.equal(activeTimers.size, 2);

  extension.disable();
  assert.equal(activeTimers.size, 0);
  assert.equal(extension._timerId, 0);
  assert.equal(extension._rotationTimerId, 0);
  assert.equal(secondIndicator.signalCount(), 0);
  assert.equal(secondMenu.signalCount(), 0);
  assert.equal(settings.signalCount(), 0);
  assert.equal(Main.panel.statusArea[extension.uuid], null);
});

test('popup pool headers show Codex/AGY official icons, strip redundant AGY prefix, and reuse icon widgets', async () => {
  const now = Date.now();
  const snapshot = {
    observedAtMs: now,
    sources: ['local-response-log', 'agy-statusline'],
    sourceKind: 'mixed-local',
    scannedFiles: 0,
    readState: 'ok',
    pools: [
      {
        id: 'codex',
        name: 'Codex',
        observedAtMs: now,
        windows: [{kind: 'fiveHour', sourceKind: 'local-response-log', remainingPercent: 88, resetsAtMs: null, observedAtMs: now}],
      },
      {
        id: 'codex_reserve',
        name: 'GPT Reserve',
        observedAtMs: now,
        windows: [{kind: 'weekly', sourceKind: 'local-response-log', remainingPercent: 100, resetsAtMs: null, observedAtMs: now}],
      },
      {
        id: 'agy:gemini-weekly',
        name: 'AGY Gemini Weekly',
        observedAtMs: now,
        windows: [{sourceKind: 'agy-statusline', remainingPercent: 73, resetsAtMs: null, observedAtMs: now}],
      },
      {
        id: 'agy:plain',
        name: 'AGY',
        observedAtMs: now,
        windows: [{sourceKind: 'agy-statusline', remainingAmount: 5, resetsAtMs: null, observedAtMs: now}],
      },
      {
        id: 'custom',
        name: 'Custom Pool',
        observedAtMs: now,
        windows: [{kind: 'fiveHour', remainingPercent: 50, resetsAtMs: null, observedAtMs: now}],
      },
    ],
  };

  const {extension, counters, visibleTexts} = await panel({usageData: snapshot, rotatePools: false});
  extension.enable();
  await new Promise(resolve => setImmediate(resolve));

  // Top bar retains full AGY prefix text while popup titles omit redundant "AGY ".
  assert.ok(visibleTexts().includes('AGY Gemini Weekly'));
  assert.ok(visibleTexts().includes('AGY'));

  const titleRows = [...extension._menuRows].filter(entry => entry.styleClass === 'codex-local-pool-title');
  assert.deepEqual(
    titleRows.map(entry => [entry.row.label.text, entry.iconName, Boolean(entry.iconWidget?.visible)]),
    [
      ['Codex', 'codex.svg', true],
      ['GPT Reserve', 'codex.svg', true],
      ['Gemini Weekly', 'agy.svg', true],
      ['AGY', 'agy.svg', true],
      ['Custom Pool', null, false],
    ]
  );

  for (const entry of titleRows.slice(0, 4)) {
    const labelIdx = entry.row.children.indexOf(entry.row.label);
    const iconIdx = entry.row.children.indexOf(entry.iconWidget);
    assert.ok(iconIdx >= 0 && iconIdx === labelIdx - 1, 'icon widget must appear immediately before row label');
    assert.equal(entry.iconWidget.style_class, 'codex-local-menu-icon');
    assert.equal(entry.iconWidget.style, `background-image: url("file:///tmp/ext/icons/${entry.iconName}");`);
  }

  // 200 unchanged refreshes must not allocate or rewrite icon widgets.
  const baseline = {...counters};
  const iconWidgets = titleRows.map(entry => entry.iconWidget);
  for (let i = 0; i < 200; i++)
    extension._renderPools(snapshot);
  assert.deepEqual(counters, baseline);
  assert.deepEqual(titleRows.map(entry => entry.iconWidget), iconWidgets);

  // Transition row 0 from Codex -> custom (hide) -> Codex (reuse) -> AGY (reuse).
  const firstIconBefore = extension._menuRows[0].iconWidget;
  extension._renderPools({
    ...snapshot,
    pools: [{
      id: 'custom',
      name: 'Custom Pool',
      observedAtMs: now,
      windows: [{kind: 'fiveHour', remainingPercent: 50, resetsAtMs: null, observedAtMs: now}],
    }],
  });
  assert.equal(extension._menuRows[0].iconWidget, firstIconBefore);
  assert.equal(extension._menuRows[0].iconWidget.visible, false);

  const createdBeforeReuse = counters.created;
  extension._renderPools({...snapshot, pools: [snapshot.pools[0]]});
  assert.equal(counters.created, createdBeforeReuse);
  assert.equal(extension._menuRows[0].iconWidget, firstIconBefore);
  assert.equal(extension._menuRows[0].iconWidget.visible, true);
  assert.equal(extension._menuRows[0].iconName, 'codex.svg');
  assert.equal(extension._menuRows[0].row.label.text, 'Codex');

  extension._renderPools({...snapshot, pools: [snapshot.pools[2]]});
  assert.equal(counters.created, createdBeforeReuse);
  assert.equal(extension._menuRows[0].iconWidget, firstIconBefore);
  assert.equal(extension._menuRows[0].iconWidget.visible, true);
  assert.equal(extension._menuRows[0].iconName, 'agy.svg');
  assert.equal(extension._menuRows[0].row.label.text, 'Gemini Weekly');

  extension._renderPools({...snapshot, pools: [snapshot.pools[0]]});
  assert.equal(extension._menuRows[0].iconWidget, firstIconBefore);
  assert.equal(extension._menuRows[0].iconWidget.visible, true);
  assert.equal(extension._menuRows[0].iconName, 'codex.svg');
  assert.equal(extension._menuRows[0].row.label.text, 'Codex');

  extension.disable();
});
