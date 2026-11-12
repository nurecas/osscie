// Keyboard shortcuts.

import { stepIn, VDIV_STEPS, TDIV_STEPS } from '../engine/units.js';
import { MODES } from '../app/schema.js';
import { MATH } from '../engine/core.js';

export function bindKeys(app) {
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = /** @type {HTMLElement} */ (e.target);
    if (t && (t.closest('input, select, textarea, [contenteditable]') || document.querySelector('dialog[open]'))) return;
    // Space and arrows belong to a focused button, tab or slider (keyboard use); Enter is never taken
    if (t && t.closest && t.closest('button, a, [role=tab], [role=slider], summary') && (e.key === ' ' || e.key.startsWith('Arrow'))) return;
    const s = app.store.get();
    const ch = app.ui.activeCh ?? 0;
    let handled = true;
    switch (e.key) {
      case ' ': app.toggleRun(); break;
      case 's': case 'S': app.single(); break;
      case 'a': case 'A': app.autoset(); break;
      case '1': case '2': case '3': case '4': {
        const c = Number(e.key) - 1;
        app.store.set(`ch.${c}.on`, !s.ch[c].on);
        break;
      }
      case 'm': case 'M': {
        const i = MODES.indexOf(s.mode);
        app.store.set('mode', MODES[(i + (e.shiftKey ? MODES.length - 1 : 1)) % MODES.length]);
        break;
      }
      case 'ArrowLeft': app.store.set('time.tdiv', stepIn(TDIV_STEPS, s.time.tdiv, -1)); break;
      case 'ArrowRight': app.store.set('time.tdiv', stepIn(TDIV_STEPS, s.time.tdiv, 1)); break;
      case 'ArrowUp': case 'ArrowDown': {
        const dir = e.key === 'ArrowUp' ? -1 : 1;
        if (ch === MATH) app.store.set('math.vdiv', stepIn(VDIV_STEPS, s.math.vdiv, dir));
        else app.store.set(`ch.${ch}.vdiv`, stepIn(VDIV_STEPS, s.ch[ch].vdiv, dir));
        break;
      }
      case 'c': case 'C': app.store.set('cursors.on', !s.cursors.on); break;
      case 'b': case 'B': app.bookmark(); break;
      case 'n': case 'N': app.ui.openDrawer(true); break;
      case 'l': case 'L': app.ui.toggleDrawer(); break;
      case 'e': case 'E': app.ui.openExport(); break;
      case 'p': case 'P': app.ui.togglePanel(); break;
      case 'f': case 'F': app.ui.fullscreen(); break;
      case '?': case 'h': case 'H': app.ui.openHelp(); break;
      case 'Escape': app.ui.closeOverlays(); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  });
}
