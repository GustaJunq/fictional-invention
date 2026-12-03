/**
 * Streamer Mode (ON/OFF), set from the game's own Settings panel (gear button):
 *   ON  - no "Save me!" (straight to the end of the run) and no hoverboard
 *   OFF - the game as is: "Save me!" and hoverboard available
 *
 * The switch is a native row of the game's Settings panel, built with the same
 * row class as "Sound" (found at runtime from the existing rows, so no minified
 * name is hard-coded) and added through the panel's own addItem().
 * Only removes features, never makes the run easier: the run stays valid and the
 * .trrun file records the mode.
 */
import { trLog } from './console';
import { hookMethod } from './hooks';
import { Settings, saveSettings } from './settings';

export function installStreamerMode(game: any, settings: Settings, onChange: () => void) {
  const app = game.app;
  const panel = app?.settings;
  let row: any = null;

  const label = () => (settings.streamerMode ? 'On' : 'Off');
  const refreshRow = () => {
    if (!row) return;
    try {
      row.subtitle.text = label();
      if (row.__diag) row.__diag.visible = !settings.streamerMode;
    } catch { /* ignore */ }
  };

  const toggle = () => {
    settings.streamerMode = !settings.streamerMode;
    saveSettings(settings);
    trLog(`streamer mode ${settings.streamerMode ? 'ON' : 'OFF'}`);
    refreshRow();
    onChange();
  };

  const addRow = () => {
    if (row || !panel?.items?.length) return;
    // The row class: parent class of an existing row (e.g. Sound) that has title + subtitle + icon button.
    const sample = panel.items.find((it: any) => it.title && it.subtitle && it.btn) ?? panel.items.find((it: any) => it.title && it.btn);
    const RowClass = sample ? Object.getPrototypeOf(sample.constructor) : null;
    if (!RowClass || typeof RowClass !== 'function') { trLog('streamer mode: settings row class not found'); return; }
    try {
      row = new RowClass({ icon: 'icon-tv.png', title: 'settings', subtitle: 'on' });
      row.title.text = 'Streamer Mode';
      row.onTap = toggle;
      row.enable = refreshRow;
      row.disable = () => {};
      // same "crossed out" mark the Sound row uses when muted, shown when the mode is OFF
      const diagSrc = sample?.diagonal;
      if (diagSrc?.texture && diagSrc.constructor) {
        const d = new diagSrc.constructor(diagSrc.texture);
        d.anchor?.set(0.5);
        row.btn.addChild(d);
        row.__diag = d;
      }
      row.__thirdrail = 'streamer-mode';
      panel.addItem(row);
      refreshRow();
      trLog('streamer mode: row added to the game Settings panel');
    } catch (e) { trLog(`streamer mode: could not add the row: ${e}`); row = null; }
  };

  if (panel) {
    // The panel builds its rows lazily on first open.
    if (panel._built) addRow();
    else hookMethod(panel, 'onBuild', { after: () => addRow() }, 'streamer:settings.onBuild');
    hookMethod(panel, 'onOpen', { after: () => { addRow(); refreshRow(); } }, 'streamer:settings.onOpen');
  } else trLog('streamer mode: game Settings panel not found');

  // Hoverboard: the double tap (and anything else) goes through hoverboard.turnOn().
  const board = game.hero?.hoverboard;
  let warned = false;
  if (board) {
    hookMethod(board, 'turnOn', {
      around: (orig, _self, args) => {
        if (!settings.streamerMode) return orig(...args);
        if (!warned) { warned = true; trLog('streamer mode: hoverboard blocked'); }
        return undefined;
      },
    }, 'streamer:hoverboard.turnOn');
  } else trLog('streamer mode: hoverboard component not found');

  return {
    row: () => row,
    toggle,
  };
}
