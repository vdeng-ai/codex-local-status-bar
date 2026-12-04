import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {LocalUsageReader} from './lib/usage-reader.js';
import {isLimitExpired} from './lib/rate-limits.js';
import {isAutoRefreshPaused} from './lib/refresh-schedule.js';

const DEFAULT_REFRESH_SECONDS = 30;
const DEFAULT_ROTATION_SECONDS = 5;
const DEFAULT_FONT_SIZE = 14;
const AGY_REFRESH_INTERVAL_US = 15 * 60 * 1_000_000;
const REFRESH_INTERVALS = new Set([15, 30, 60, 120]);
const ROTATION_INTERVALS = new Set([3, 5, 10, 15]);
const PANEL_BOXES = ['left', 'right'];
// Keep actor counts and local-data labels bounded even if a log is malformed.
const MAX_VISIBLE_POOLS = 8;
const MAX_VISIBLE_WINDOWS = 2;
const MAX_LABEL_CHARS = 64;
const PROVIDER_ICONS = {
  codex: 'codex.svg',
  agy: 'agy.svg',
};
const SOURCE_NAMES = {
  'local-response-log': 'response log',
  'session-jsonl': 'session JSONL',
  'agy-statusline': 'AGY status line',
};

function setLabelText(label, text) {
  if (label.text !== text)
    label.text = text;
}

function remainingText(limit) {
  if (Number.isFinite(limit?.remainingPercent))
    return `${Math.round(limit.remainingPercent)}%`;
  return limit?.remainingAmount?.toLocaleString() ?? '--';
}

function levelClass(limit) {
  if (!Number.isFinite(limit?.remainingPercent))
    return 'codex-local-unknown';
  if (limit.remainingPercent >= 70)
    return 'codex-local-good';
  if (limit.remainingPercent >= 30)
    return 'codex-local-warning';
  return 'codex-local-critical';
}

function localDateTime(ms) {
  if (!Number.isFinite(ms))
    return null;
  return GLib.DateTime.new_from_unix_local(Math.floor(ms / 1000));
}

function sameLocalDate(a, b) {
  return a && b &&
    a.get_year() === b.get_year() &&
    a.get_month() === b.get_month() &&
    a.get_day_of_month() === b.get_day_of_month();
}

function formatReset(ms) {
  const reset = localDateTime(ms);
  if (!reset)
    return 'reset unknown';

  const now = GLib.DateTime.new_now_local();
  if (sameLocalDate(reset, now))
    return `resets ${reset.format('%H:%M')}`;

  return `resets ${reset.format('%b %e %H:%M')}`;
}

function formatFreshness(ms, prefix = 'Latest local quota update') {
  if (!Number.isFinite(ms))
    return `${prefix}: unavailable`;

  const ageSeconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (ageSeconds < 60)
    return `${prefix}: ${ageSeconds}s ago`;
  if (ageSeconds < 3600)
    return `${prefix}: ${Math.floor(ageSeconds / 60)}m ago`;
  if (ageSeconds < 86400)
    return `${prefix}: ${Math.floor(ageSeconds / 3600)}h ago`;

  const date = localDateTime(ms);
  return date ? `${prefix}: ${date.format('%b %e %H:%M')}` : `${prefix}: unknown`;
}

function windowText(limit) {
  if (!limit)
    return '--';
  if (limit.kind === 'fiveHour')
    return '5h';
  if (limit.kind === 'weekly')
    return '7d';

  const minutes = Number(limit.windowMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0)
    return '?';
  if (minutes % 1440 === 0)
    return `${minutes / 1440}d`;
  if (minutes % 60 === 0)
    return `${minutes / 60}h`;
  return `${minutes}m`;
}

function showWindowPrefix(limit) {
  return limit.sourceKind !== 'agy-statusline' || Boolean(limit.kind);
}

function popupWindowText(limit) {
  if (!limit)
    return '--: unavailable';
  const prefix = showWindowPrefix(limit) ? `${windowText(limit)}: ` : '';
  if (isLimitExpired(limit))
    return `${prefix}reset passed · waiting for a newer local snapshot`;
  return `${prefix}${remainingText(limit)} left · ${formatReset(limit.resetsAtMs)}`;
}

function panelPoolName(pool, showCodexName = false) {
  if (pool.id === 'codex')
    return showCodexName ? 'Codex' : null;
  if (pool.name === 'GPT Reserve')
    return 'Reserve';
  return pool.name;
}

function poolProvider(pool) {
  if (!pool)
    return null;
  if (typeof pool.id === 'string' && (pool.id === 'agy' || pool.id.startsWith('agy:')))
    return 'agy';
  if (pool.windows?.some(limit => limit?.sourceKind === 'agy-statusline'))
    return 'agy';
  if (pool.id === 'codex' || pool.windows?.some(
    limit => limit?.sourceKind === 'local-response-log' || limit?.sourceKind === 'session-jsonl'))
    return 'codex';
  return null;
}

function popupPoolTitle(pool, provider) {
  const rawName = String(pool?.name ?? '').trim();
  if (provider === 'agy') {
    const stripped = rawName.replace(/^AGY\s+/i, '').trim();
    return (stripped || 'AGY').slice(0, MAX_LABEL_CHARS);
  }
  return rawName.slice(0, MAX_LABEL_CHARS);
}

function poolLabelCount(pool, showCodexName) {
  const nameCount = panelPoolName(pool, showCodexName) ? 1 : 0;
  const windowCount = Math.min(pool.windows?.length ?? 0, MAX_VISIBLE_WINDOWS);
  const windowLabelCount = windowCount > 0 ? windowCount * 2 - 1 : 0;
  return nameCount + windowLabelCount;
}

function appendPoolPanelItems(panel, pool, showCodexName) {
  const poolName = panelPoolName(pool, showCodexName);
  if (poolName) {
    panel.push({
      text: poolName.slice(0, MAX_LABEL_CHARS),
      styleClass: 'codex-local-pool-name',
    });
  }

  const windows = (pool.windows ?? []).slice(0, MAX_VISIBLE_WINDOWS);
  windows.forEach((limit, windowIndex) => {
    if (windowIndex > 0)
      panel.push({text: '/', styleClass: 'codex-local-separator'});
    const visibleLimit = isLimitExpired(limit) ? null : limit;
    const prefix = showWindowPrefix(limit) ? `${windowText(limit)} ` : '';
    panel.push({
      text: `${prefix}${remainingText(visibleLimit)}`,
      styleClass: `codex-local-window ${levelClass(visibleLimit)}`,
    });
  });
}

function iconStyleForFile(extensionPath, iconBasename) {
  return `background-image: url("file://${extensionPath}/icons/${iconBasename}");`;
}

export default class CodexLocalStatusBarExtension extends Extension {
  enable() {
    this._reader = new LocalUsageReader();
    this._settings = this.getSettings();
    this._cancellable = new Gio.Cancellable();
    this._timerId = 0;
    this._rotationTimerId = 0;
    this._refreshInFlight = false;
    this._refreshQueued = false;
    this._lastAgyReadUs = -Infinity;
    this._settingsSignalIds = [];
    this._indicatorSignalIds = [];
    this._menuSignalIds = [];
    this._isHovered = false;
    this._isMenuOpen = false;
    this._activePoolId = null;
    this._activePoolIndex = 0;
    this._renderedPools = [];
    this._lastUsage = null;
    this._lastReadError = null;

    this._settingsSignalIds.push(
      this._settings.connect('changed::panel-position', () => this._rebuildIndicator()),
      this._settings.connect('changed::refresh-interval', () => this._onRefreshIntervalChanged()),
      this._settings.connect('changed::font-size', () => this._applyFontSize()),
      this._settings.connect('changed::rotate-pools', () => this._onRotatePoolsChanged()),
      this._settings.connect('changed::rotation-interval', () => this._onRotationIntervalChanged())
    );

    this._buildIndicator();
    this._requestRefresh(false);
    this._startTimer();
  }

  disable() {
    this._stopTimer();
    this._stopRotationTimer();
    this._cancellable?.cancel();
    this._reader?.destroy();

    if (this._settings) {
      for (const signalId of this._settingsSignalIds ?? [])
        this._settings.disconnect(signalId);
    }
    this._settingsSignalIds = [];

    this._destroyIndicator();

    this._reader = null;
    this._settings = null;
    this._cancellable = null;
    this._refreshInFlight = false;
    this._refreshQueued = false;
    this._activePoolId = null;
    this._activePoolIndex = 0;
    this._renderedPools = [];
    this._lastUsage = null;
    this._lastReadError = null;
  }

  _buildIndicator() {
    this._panelLabels = [];
    this._menuRows = [];
    this._indicator = new PanelMenu.Button(0.0, 'Codex Local Usage');

    const box = new St.BoxLayout({
      style_class: 'panel-status-menu-box codex-local-panel',
      y_align: Clutter.ActorAlign.CENTER,
    });

    const icon = new St.Widget({
      style_class: 'codex-local-icon',
      style: iconStyleForFile(this.path, 'quota-mark.svg'),
      y_align: Clutter.ActorAlign.CENTER,
    });

    this._usageBox = new St.BoxLayout({
      style_class: 'codex-local-usage-box',
      y_align: Clutter.ActorAlign.CENTER,
    });

    box.add_child(icon);
    box.add_child(this._usageBox);
    this._indicator.add_child(box);

    const titleItem = new PopupMenu.PopupMenuItem(
      'Quota usage',
      {reactive: false}
    );
    titleItem.label.add_style_class_name('codex-local-menu-title');
    this._indicator.menu.addMenuItem(titleItem);

    this._poolSection = new PopupMenu.PopupMenuSection();
    this._indicator.menu.addMenuItem(this._poolSection);
    this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    this._freshnessItem = new PopupMenu.PopupMenuItem(
      'Latest local quota update: unavailable',
      {reactive: false}
    );
    this._sourceItem = new PopupMenu.PopupMenuItem(
      'Source: local quota snapshots',
      {reactive: false}
    );
    this._sourceItem.label.add_style_class_name('codex-local-muted');
    this._indicator.menu.addMenuItem(this._freshnessItem);
    this._indicator.menu.addMenuItem(this._sourceItem);

    this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    this._indicator.menu.addAction('Refresh local data', () => this._requestRefresh(true));
    this._indicator.menu.addAction('Settings…', () => this.openPreferences());

    Main.panel.addToStatusArea(
      this.uuid,
      this._indicator,
      1,
      this._panelBox()
    );

    this._indicatorSignalIds = [
      this._indicator.connect('enter-event', () => {
        this._isHovered = true;
        this._syncRotationTimer();
        return Clutter.EVENT_PROPAGATE;
      }),
      this._indicator.connect('leave-event', (_actor, event) => {
        const related = event?.get_related?.();
        if (related && this._indicator?.contains?.(related))
          return Clutter.EVENT_PROPAGATE;
        this._isHovered = false;
        this._syncRotationTimer();
        return Clutter.EVENT_PROPAGATE;
      }),
    ];
    this._menuSignalIds = [
      this._indicator.menu.connect('open-state-changed', (_menu, isOpen) => {
        this._isMenuOpen = Boolean(isOpen);
        this._syncRotationTimer();
      }),
    ];

    this._renderPools(this._lastUsage);
  }

  _destroyIndicator() {
    this._stopRotationTimer();
    this._isHovered = false;
    this._isMenuOpen = false;
    this._renderedPools = [];

    const indicator = this._indicator;
    if (!indicator)
      return;

    for (const signalId of this._indicatorSignalIds ?? [])
      indicator.disconnect?.(signalId);
    this._indicatorSignalIds = [];

    for (const signalId of this._menuSignalIds ?? [])
      indicator.menu?.disconnect?.(signalId);
    this._menuSignalIds = [];

    indicator.destroy();
    if (Main.panel.statusArea[this.uuid] === indicator)
      Main.panel.statusArea[this.uuid] = null;

    this._indicator = null;
    this._panelLabels = [];
    this._menuRows = [];
    this._usageBox = null;
    this._poolSection = null;
    this._freshnessItem = null;
    this._sourceItem = null;
  }

  _rebuildIndicator() {
    if (!this._settings || !this._reader)
      return;

    this._destroyIndicator();
    this._buildIndicator();
    this._requestRefresh(false);
  }

  _panelBox() {
    const selected = this._settings?.get_enum('panel-position') ?? 1;
    return PANEL_BOXES[selected] ?? 'right';
  }

  _refreshSeconds() {
    const selected = this._settings?.get_enum('refresh-interval') ?? DEFAULT_REFRESH_SECONDS;
    return REFRESH_INTERVALS.has(selected) ? selected : DEFAULT_REFRESH_SECONDS;
  }

  _rotatePools() {
    return this._settings?.get_boolean('rotate-pools') ?? true;
  }

  _rotationSeconds() {
    const selected = this._settings?.get_enum('rotation-interval') ?? DEFAULT_ROTATION_SECONDS;
    return ROTATION_INTERVALS.has(selected) ? selected : DEFAULT_ROTATION_SECONDS;
  }

  _fontSize() {
    const selected = this._settings?.get_enum('font-size') ?? DEFAULT_FONT_SIZE;
    return selected >= 12 && selected <= 32 ? selected : DEFAULT_FONT_SIZE;
  }

  _applyFontSize() {
    const style = `font-size: ${this._fontSize()}px;`;
    for (const child of this._usageBox?.get_children() ?? [])
      child.set_style?.(style);
  }

  _syncPanelLabels(items, reserveCount = items.length) {
    // Ordinary refreshes and rotation ticks update properties only. Never
    // destroy/recreate actors on a timer: these wrappers share Shell's GC heap.
    const totalSlots = Math.max(items.length, reserveCount);
    const fontStyle = `font-size: ${this._fontSize()}px;`;
    for (let i = 0; i < totalSlots; i++) {
      let label = this._panelLabels[i];
      if (i < items.length) {
        const {text, styleClass} = items[i];
        if (!label) {
          label = new St.Label({
            text,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: styleClass,
          });
          label.set_style(fontStyle);
          this._usageBox.add_child(label);
          this._panelLabels.push(label);
        } else {
          setLabelText(label, text);
          if (label.style_class !== styleClass)
            label.set_style_class_name(styleClass);
          if (!label.visible)
            label.show();
        }
      } else {
        if (!label) {
          label = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'codex-local-window',
          });
          label.set_style(fontStyle);
          label.hide();
          this._usageBox.add_child(label);
          this._panelLabels.push(label);
        } else if (label.visible) {
          label.hide();
        }
      }
    }
    for (let i = totalSlots; i < this._panelLabels.length; i++) {
      const label = this._panelLabels[i];
      if (label.visible)
        label.hide();
    }
  }

  _syncMenuRows(items) {
    for (let i = 0; i < items.length; i++) {
      const {text, styleClass = '', icon = null, separator = false} = items[i];
      let entry = this._menuRows[i];
      if (entry && entry.separator !== separator) {
        entry.row.destroy();
        entry = null;
      }
      if (!entry) {
        const row = separator
          ? new PopupMenu.PopupSeparatorMenuItem()
          : new PopupMenu.PopupMenuItem(text, {reactive: false});
        entry = {row, separator, styleClass: '', iconWidget: null, iconName: null};
        this._menuRows[i] = entry;
        this._poolSection.addMenuItem(row, i);
      }
      if (!separator) {
        setLabelText(entry.row.label, text);
        if (entry.styleClass !== styleClass) {
          if (entry.styleClass)
            entry.row.label.remove_style_class_name(entry.styleClass);
          if (styleClass)
            entry.row.label.add_style_class_name(styleClass);
          entry.styleClass = styleClass;
        }
        if (icon) {
          if (!entry.iconWidget) {
            entry.iconWidget = new St.Widget({
              style_class: 'codex-local-menu-icon',
              y_align: Clutter.ActorAlign.CENTER,
            });
            entry.row.insert_child_below(entry.iconWidget, entry.row.label);
          }
          if (entry.iconName !== icon) {
            entry.iconWidget.set_style(iconStyleForFile(this.path, icon));
            entry.iconName = icon;
          }
          if (!entry.iconWidget.visible)
            entry.iconWidget.show();
        } else if (entry.iconWidget?.visible) {
          entry.iconWidget.hide();
        }
      }
    }
    while (this._menuRows.length > items.length)
      this._menuRows.pop().row.destroy();
  }

  _resolveActivePoolIndex(pools) {
    if (pools.length === 0) {
      this._activePoolId = null;
      this._activePoolIndex = 0;
      return 0;
    }

    let index = -1;
    if (this._activePoolId !== null && this._activePoolId !== undefined)
      index = pools.findIndex(pool => pool.id === this._activePoolId);

    if (index < 0)
      index = Math.max(0, Math.min(this._activePoolIndex ?? 0, pools.length - 1));

    this._activePoolIndex = index;
    this._activePoolId = pools[index].id ?? null;
    return index;
  }

  _renderPanelPools(pools) {
    if (!this._usageBox)
      return;

    const panel = [];
    let reserveCount = 0;
    if (pools.length === 0) {
      this._activePoolId = null;
      this._activePoolIndex = 0;
      panel.push({text: '5h -- / 7d --', styleClass: 'codex-local-window codex-local-unknown'});
    } else if (pools.length > 1 && this._rotatePools()) {
      const activeIndex = this._resolveActivePoolIndex(pools);
      appendPoolPanelItems(panel, pools[activeIndex], true);
      panel.push({
        text: `${activeIndex + 1}/${pools.length}`,
        styleClass: 'codex-local-pool-page',
      });
      for (const pool of pools)
        reserveCount = Math.max(reserveCount, poolLabelCount(pool, true) + 1);
    } else {
      if (pools.length === 1) {
        this._activePoolId = pools[0].id ?? null;
        this._activePoolIndex = 0;
      }
      pools.forEach((pool, poolIndex) => {
        if (poolIndex > 0)
          panel.push({text: '|', styleClass: 'codex-local-pool-divider'});
        appendPoolPanelItems(panel, pool, false);
      });
    }

    this._syncPanelLabels(panel, reserveCount);
  }

  _renderPools(usage) {
    if (!this._usageBox || !this._poolSection)
      return;

    const menu = [];
    const pools = (usage?.pools ?? []).slice(0, MAX_VISIBLE_POOLS);
    this._renderedPools = pools;
    if (pools.length === 0)
      menu.push({text: 'No local quota snapshot found yet'});

    pools.forEach((pool, poolIndex) => {
      const windows = (pool.windows ?? []).slice(0, MAX_VISIBLE_WINDOWS);
      const provider = poolProvider(pool);
      menu.push({
        text: popupPoolTitle(pool, provider),
        styleClass: 'codex-local-pool-title',
        icon: provider ? PROVIDER_ICONS[provider] : null,
      });
      for (const limit of windows) {
        menu.push({text: popupWindowText(limit)});
        if (limit.sourceKind === 'agy-statusline')
          continue;
        menu.push({
          text: `${formatFreshness(limit.observedAtMs, 'Updated')} · ${SOURCE_NAMES[limit.sourceKind] ?? 'response log'}`,
          styleClass: 'codex-local-muted',
        });
      }
      menu.push({
        text: formatFreshness(pool.observedAtMs, 'Updated'),
        styleClass: 'codex-local-muted',
      });
      if (poolIndex < pools.length - 1)
        menu.push({separator: true});
    });

    this._renderPanelPools(pools);
    this._syncMenuRows(menu);
    this._syncRotationTimer(pools.length);
  }

  _shouldRotate(poolCount = this._renderedPools?.length ?? 0) {
    return Boolean(
      this._indicator &&
      this._rotatePools() &&
      poolCount > 1 &&
      !this._isHovered &&
      !this._isMenuOpen
    );
  }

  _syncRotationTimer(poolCount = this._renderedPools?.length ?? 0) {
    if (!this._shouldRotate(poolCount)) {
      this._stopRotationTimer();
      return;
    }

    if (this._rotationTimerId)
      return;

    this._rotationTimerId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      this._rotationSeconds(),
      () => {
        this._advancePoolRotation();
        return GLib.SOURCE_CONTINUE;
      }
    );
  }

  _stopRotationTimer() {
    if (!this._rotationTimerId)
      return;

    GLib.Source.remove(this._rotationTimerId);
    this._rotationTimerId = 0;
  }

  _advancePoolRotation() {
    const pools = this._renderedPools ?? [];
    if (!this._indicator || !this._usageBox || !this._rotatePools() || pools.length <= 1) {
      this._stopRotationTimer();
      return;
    }

    const currentIndex = this._resolveActivePoolIndex(pools);
    const nextIndex = (currentIndex + 1) % pools.length;
    this._activePoolIndex = nextIndex;
    this._activePoolId = pools[nextIndex].id ?? null;
    this._renderPanelPools(pools);
  }

  _onRotatePoolsChanged() {
    if (!this._settings || !this._indicator)
      return;

    this._renderPools(this._lastUsage);
  }

  _onRotationIntervalChanged() {
    if (!this._settings || !this._indicator)
      return;

    this._stopRotationTimer();
    this._syncRotationTimer();
  }

  _startTimer() {
    this._stopTimer();

    this._timerId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      this._refreshSeconds(),
      () => {
        this._requestRefresh(false);
        return GLib.SOURCE_CONTINUE;
      }
    );
  }

  _stopTimer() {
    if (!this._timerId)
      return;

    GLib.Source.remove(this._timerId);
    this._timerId = 0;
  }

  _onRefreshIntervalChanged() {
    if (!this._settings || !this._reader)
      return;

    this._startTimer();
    this._requestRefresh(false);
  }

  _requestRefresh(force) {
    if (!this._reader || !this._indicator || !this._cancellable)
      return;

    if (this._refreshInFlight) {
      this._refreshQueued ||= force;
      return;
    }

    const now = new Date();
    const minute = now.getHours() * 60 + now.getMinutes();
    const nowUs = GLib.get_monotonic_time();
    const codex = force || !isAutoRefreshPaused(this._settings, 'codex', minute);
    const agy = force || (!isAutoRefreshPaused(this._settings, 'agy', minute) &&
      nowUs - this._lastAgyReadUs >= AGY_REFRESH_INTERVAL_US);
    if (!codex && !agy) {
      this._renderPools(this._lastUsage);
      if (this._lastUsage)
        this._showSourceStatus(this._lastUsage);
      return;
    }

    if (force)
      this._reader.clearCache();
    if (agy)
      this._lastAgyReadUs = nowUs;
    void this._refresh({codex, agy});
  }

  _showSourceStatus(usage) {
    setLabelText(this._freshnessItem.label, formatFreshness(usage.observedAtMs));
    let sourceText;
    if (usage.sources.includes('agy-statusline')) {
      sourceText = `Source: ${usage.sources.map(source => SOURCE_NAMES[source]).join(' + ')}`;
    } else if (usage.sourceKind === 'mixed-local') {
      sourceText = `Source: Codex response log + session JSONL · ${this._refreshSeconds()}s`;
    } else if (usage.sourceKind === 'local-response-log') {
      sourceText = `Source: Codex local response log · session fallback · ${this._refreshSeconds()}s`;
    } else if (usage.sourceKind === 'session-jsonl') {
      sourceText = `Source: Codex session JSONL · ${usage.scannedFiles} file(s) · ${this._refreshSeconds()}s`;
    } else {
      sourceText = `Source: no local quota snapshot · ${this._refreshSeconds()}s`;
    }
    if (usage.readState === 'degraded')
      sourceText += ' · one local source failed · retries delayed';
    setLabelText(this._sourceItem.label, sourceText);
  }

  async _refresh(providers) {
    const reader = this._reader;
    const cancellable = this._cancellable;
    if (!reader || !this._indicator || !cancellable)
      return;

    this._refreshInFlight = true;

    try {
      const usage = await reader.readLatest(cancellable, providers);

      if (reader !== this._reader || cancellable !== this._cancellable ||
          cancellable.is_cancelled() || !this._indicator)
        return;

      const diagnostics = [
        usage.logError ? `response log: ${usage.logError.message}` : null,
        usage.sessionError ? `session JSONL: ${usage.sessionError.message}` : null,
        usage.agyError ? `AGY status line: ${usage.agyError.message}` : null,
      ].filter(Boolean).join('; ');
      if (diagnostics && diagnostics !== this._lastReadError)
        console.warn(`Codex Local Status Bar local source read failed: ${diagnostics}`);
      this._lastReadError = diagnostics || null;

      if (usage.readState === 'error') {
        this._renderPools(this._lastUsage);
        setLabelText(this._freshnessItem.label, this._lastUsage
          ? formatFreshness(this._lastUsage.observedAtMs, 'Read failed · previous snapshot')
          : 'Local quota read failed; see GNOME Shell logs');
        setLabelText(this._sourceItem.label, 'Source: local quota sources failed · retries delayed');
        return;
      }

      this._lastUsage = usage;
      this._renderPools(usage);
      this._showSourceStatus(usage);
    } catch (error) {
      if (cancellable.is_cancelled() || reader !== this._reader)
        return;

      console.error(`Codex Local Status Bar could not read local quota data: ${error.stack ?? error.message}`);
      if (!this._indicator)
        return;

      this._renderPools(this._lastUsage);
      setLabelText(this._freshnessItem.label, 'Local quota read failed; see GNOME Shell logs');
    } finally {
      if (reader !== this._reader)
        return;

      this._refreshInFlight = false;
      if (this._refreshQueued && this._indicator) {
        this._refreshQueued = false;
        this._requestRefresh(true);
      }
    }
  }
}
