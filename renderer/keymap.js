// Customisable keyboard shortcuts. Bindings are stored per computer.
// A combo is "Mod+Shift+Alt+<KeyboardEvent.code>" (Mod = ⌘ on Mac, Ctrl on Windows).

export const ACTIONS = [
  { id: 'go', group: 'Show', label: 'GO (fire standby cue)', keys: ['Space'] },
  { id: 'panic', group: 'Show', label: 'Panic: stop all audio now', keys: ['Escape'] },
  { id: 'pause', group: 'Show', label: 'Pause / resume all audio', keys: ['KeyP'] },
  { id: 'stopAll', group: 'Show', label: 'Fade out all audio', keys: ['Period'] },
  { id: 'stopCue', group: 'Show', label: 'Stop one cue (the selected one if playing, else the last one started)', keys: ['Comma'] },
  { id: 'house', group: 'Show', label: 'House lights on / off', keys: ['KeyH'] },
  { id: 'blackout', group: 'Show', label: 'Blackout on / off', keys: ['KeyB'] },
  { id: 'standbyUp', group: 'Cue list', label: 'Move standby up', keys: ['ArrowUp'] },
  { id: 'standbyDown', group: 'Cue list', label: 'Move standby down', keys: ['ArrowDown'] },
  { id: 'moveCueUp', group: 'Cue list', label: 'Move cue up in list', keys: ['Mod+ArrowUp'] },
  { id: 'moveCueDown', group: 'Cue list', label: 'Move cue down in list', keys: ['Mod+ArrowDown'] },
  { id: 'deleteItem', group: 'Cue list', label: 'Delete selected marker or cue', keys: ['Backspace', 'Delete'] },
  { id: 'toggleInfo', group: 'Timeline', label: 'Switch waveform / cue info (swap layout)', keys: ['KeyI'] },
  { id: 'addLook', group: 'Timeline', label: 'Add look at playhead / cursor', keys: ['KeyM'] },
  { id: 'record', group: 'Timeline', label: 'Arm record (then 1-9 drop looks)', keys: ['KeyR'] },
  { id: 'nudgeLeft', group: 'Timeline', label: 'Nudge marker 0.1 s earlier', keys: ['ArrowLeft'] },
  { id: 'nudgeRight', group: 'Timeline', label: 'Nudge marker 0.1 s later', keys: ['ArrowRight'] },
  { id: 'nudgeLeftBig', group: 'Timeline', label: 'Nudge marker 1 s earlier', keys: ['Shift+ArrowLeft'] },
  { id: 'nudgeRightBig', group: 'Timeline', label: 'Nudge marker 1 s later', keys: ['Shift+ArrowRight'] },
  { id: 'undo', group: 'Editing', label: 'Undo', keys: ['Mod+KeyZ'] },
  { id: 'redo', group: 'Editing', label: 'Redo', keys: ['Mod+Shift+KeyZ'] },
  { id: 'sandbox', group: 'Live', label: 'Sandbox on / off', keys: ['KeyS'] },
  { id: 'tapTempo', group: 'Live', label: 'Tap tempo', keys: ['KeyT'] },
  { id: 'releaseLive', group: 'Live', label: 'Release all live buttons', keys: ['KeyX'] },
  { id: 'backToShow', group: 'Live', label: 'Back to show (fade everything on Live away)', keys: ['Shift+KeyX'] },
  { id: 'tabShow', group: 'Navigation', label: 'Go to Show', keys: ['Mod+Digit1'] },
  { id: 'tabLive', group: 'Navigation', label: 'Go to Live', keys: ['Mod+Digit2'] },
  { id: 'tabScenes', group: 'Navigation', label: 'Go to Scenes & FX', keys: ['Mod+Digit3'] },
  { id: 'tabStage', group: 'Navigation', label: 'Go to Stage', keys: ['Mod+Digit4'] },
  { id: 'tabPatch', group: 'Navigation', label: 'Go to Patch', keys: ['Mod+Digit5'] },
  { id: 'tabSettings', group: 'Navigation', label: 'Settings', keys: ['Mod+Comma'] },
  { id: 'help', group: 'Navigation', label: 'How to Use guide', keys: ['F1'] },
];

// Actions that still work while typing in a text box.
export const WORKS_WHILE_TYPING = new Set(['panic', 'tabSettings', 'help']);

export function defaultKeymap() {
  return Object.fromEntries(ACTIONS.map((a) => [a.id, [...a.keys]]));
}

export function mergeKeymap(saved) {
  const km = defaultKeymap();
  if (saved && typeof saved === 'object') {
    for (const id of Object.keys(km)) if (Array.isArray(saved[id])) km[id] = saved[id].filter((k) => typeof k === 'string');
  }
  return km;
}

const MODIFIER_CODES = new Set(['MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'CapsLock', 'Fn']);

export function comboFromEvent(e) {
  if (MODIFIER_CODES.has(e.code)) return null;
  const parts = [];
  if (e.metaKey || e.ctrlKey) parts.push('Mod');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  parts.push(e.code);
  return parts.join('+');
}

export function findAction(keymap, combo) {
  if (!combo) return null;
  for (const [id, keys] of Object.entries(keymap)) if (keys.includes(combo)) return id;
  return null;
}

const NAMES = {
  Space: 'Space', Escape: 'Esc', Period: '.', Comma: ',', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
  BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`', Backspace: '⌫', Delete: 'Del', Enter: '↩', Tab: 'Tab',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'PgUp', PageDown: 'PgDn', Home: 'Home', End: 'End',
};

export function formatCombo(combo, isMac = true) {
  return combo.split('+').map((p) => {
    if (p === 'Mod') return isMac ? '⌘' : 'Ctrl';
    if (p === 'Shift') return isMac ? '⇧' : 'Shift';
    if (p === 'Alt') return isMac ? '⌥' : 'Alt';
    if (NAMES[p]) return NAMES[p];
    if (/^Key[A-Z]$/.test(p)) return p.slice(3);
    if (/^Digit\d$/.test(p)) return p.slice(5);
    if (/^Numpad/.test(p)) return `Num ${p.slice(6)}`;
    return p;
  }).join(isMac ? '' : '+');
}
