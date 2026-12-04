import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PANEL_POSITION_LABELS = ['Left', 'Right'];
const REFRESH_INTERVALS = [15, 30, 60, 120];
const REFRESH_INTERVAL_LABELS = ['15 seconds', '30 seconds', '60 seconds', '120 seconds'];
const ROTATION_INTERVALS = [3, 5, 10, 15];
const ROTATION_INTERVAL_LABELS = ['3 seconds', '5 seconds', '10 seconds', '15 seconds'];
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 32;

function addPauseRows(group, settings, provider) {
  const enabledKey = `${provider}-pause-enabled`;
  const pauseRow = new Adw.SwitchRow({title: 'Pause automatic refresh'});
  settings.bind(enabledKey, pauseRow, 'active', Gio.SettingsBindFlags.DEFAULT);
  group.add(pauseRow);

  for (const [edge, title] of [['start', 'From'], ['end', 'Until']]) {
    const key = `${provider}-pause-${edge}`;
    const minutes = settings.get_int(key);
    const hoursText = String(Math.floor(minutes / 60)).padStart(2, '0');
    const minutesText = String(minutes % 60).padStart(2, '0');
    const row = new Adw.EntryRow({title, text: `${hoursText}:${minutesText}`});

    row.connect('notify::text', () => {
      const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(row.text);
      if (!time) {
        row.add_css_class('error');
        return;
      }
      row.remove_css_class('error');
      settings.set_int(key, Number(time[1]) * 60 + Number(time[2]));
    });
    settings.bind(enabledKey, row, 'sensitive', Gio.SettingsBindFlags.GET);
    group.add(row);
  }
}

export default class CodexLocalStatusBarPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    this._settings = this.getSettings();

    window.set_default_size(520, 420);

    const page = new Adw.PreferencesPage({
      title: 'Codex Local Status Bar',
      icon_name: 'preferences-system-symbolic',
    });

    const appearanceGroup = new Adw.PreferencesGroup({
      title: 'Top bar',
      description: 'Choose where the Codex quota indicator appears.',
    });

    const positionRow = new Adw.ComboRow({
      title: 'Position',
      subtitle: 'Changes are applied immediately.',
      model: Gtk.StringList.new(PANEL_POSITION_LABELS),
      selected: this._settings.get_enum('panel-position'),
    });

    positionRow.connect('notify::selected', row => {
      this._settings.set_enum('panel-position', row.selected);
    });

    const currentFontSize = this._settings.get_enum('font-size');
    const fontSizeAdjustment = new Gtk.Adjustment({
      lower: MIN_FONT_SIZE,
      upper: MAX_FONT_SIZE,
      step_increment: 1,
      page_increment: 2,
      value: currentFontSize,
    });
    const fontSizeRow = new Adw.SpinRow({
      title: 'Font size',
      subtitle: 'Top-bar quota text size in pixels.',
      adjustment: fontSizeAdjustment,
      digits: 0,
      numeric: true,
      snap_to_ticks: true,
    });

    fontSizeRow.connect('notify::value', row => {
      this._settings.set_enum('font-size', Math.round(row.value));
    });

    const rotatePoolsRow = new Adw.SwitchRow({
      title: 'Rotate quota pools',
      subtitle: 'Show one quota group at a time when multiple pools exist.',
    });
    this._settings.bind(
      'rotate-pools',
      rotatePoolsRow,
      'active',
      Gio.SettingsBindFlags.DEFAULT
    );

    const currentRotation = this._settings.get_enum('rotation-interval');
    const currentRotationIndex = Math.max(0, ROTATION_INTERVALS.indexOf(currentRotation));
    const rotationIntervalRow = new Adw.ComboRow({
      title: 'Rotation interval',
      model: Gtk.StringList.new(ROTATION_INTERVAL_LABELS),
      selected: currentRotationIndex,
    });
    this._settings.bind(
      'rotate-pools',
      rotationIntervalRow,
      'sensitive',
      Gio.SettingsBindFlags.GET
    );

    rotationIntervalRow.connect('notify::selected', row => {
      const seconds = ROTATION_INTERVALS[row.selected] ?? 5;
      if (this._settings.get_enum('rotation-interval') !== seconds)
        this._settings.set_enum('rotation-interval', seconds);
    });

    const rotationSignalId = this._settings.connect('changed::rotation-interval', () => {
      const seconds = this._settings.get_enum('rotation-interval');
      const index = Math.max(0, ROTATION_INTERVALS.indexOf(seconds));
      if (rotationIntervalRow.selected !== index)
        rotationIntervalRow.selected = index;
    });
    window.connect('close-request', () => {
      this._settings?.disconnect(rotationSignalId);
      return false;
    });

    appearanceGroup.add(positionRow);
    appearanceGroup.add(fontSizeRow);
    appearanceGroup.add(rotatePoolsRow);
    appearanceGroup.add(rotationIntervalRow);
    page.add(appearanceGroup);

    const updateGroup = new Adw.PreferencesGroup({
      title: 'Codex refresh',
    });

    const currentInterval = this._settings.get_enum('refresh-interval');
    const currentIndex = Math.max(0, REFRESH_INTERVALS.indexOf(currentInterval));
    const refreshRow = new Adw.ComboRow({
      title: 'Refresh interval',
      model: Gtk.StringList.new(REFRESH_INTERVAL_LABELS),
      selected: currentIndex,
    });

    refreshRow.connect('notify::selected', row => {
      const seconds = REFRESH_INTERVALS[row.selected] ?? 30;
      this._settings.set_enum('refresh-interval', seconds);
    });

    updateGroup.add(refreshRow);
    const agyGroup = new Adw.PreferencesGroup({title: 'AGY refresh'});
    for (const [group, provider] of [[updateGroup, 'codex'], [agyGroup, 'agy']]) {
      addPauseRows(group, this._settings, provider);
      page.add(group);
    }

    window.add(page);
  }
}
