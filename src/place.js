'use strict';
// Remembers where a window was, and puts it back there.
// load() gives the saved place {x, y, width, height, max}; save(place) stores it.

// The saved place, or only its size if that part of the desktop is no longer there (a screen was unplugged).
function usable(at, screen) {
  if (!at || ![at.x, at.y, at.width, at.height].every(Number.isFinite)) return null;
  const a = screen.getDisplayMatching(at).workArea;
  // Enough of the title bar has to be on a screen to take hold of. Windows puts a snapped window a few pixels over the edge.
  const ok = at.x + at.width >= a.x + 80 && at.x + 80 <= a.x + a.width && at.y >= a.y - 12 && at.y + 40 <= a.y + a.height;
  const size = { width: Math.min(at.width, a.width + 20), height: Math.min(at.height, a.height + 20) };
  return ok ? { x: at.x, y: at.y, ...size } : size;
}

// Options for the new window: its usual size, or where it was last time.
const options = (usual, load, screen) => ({ ...usual, ...(usable(load(), screen) || {}) });

// Call once the window has been made and before it is shown.
function keep(w, { load, save, screen, now = Date.now, wait = 500, settle = 1000 }) {
  const old = load();
  const at = usable(old, screen);
  const same = (a, b) => ['x', 'y', 'width', 'height'].every((k) => a[k] === b[k]);
  // With screens of different scaling, the first try can come out the wrong size, and the second is right.
  if (at && 'x' in at) for (let i = 0; i < 2 && !same(w.getBounds(), at); i++) w.setBounds(at);
  if (old && old.max) w.once('show', () => w.maximize());
  const made = now();
  let timer = null;
  const remember = () => {
    clearTimeout(timer); timer = null;
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    const max = w.isMaximized();
    // A window snapped to half the screen counts as not maximised, and its "normal" place is where it was
    // before, so that is only right to use when it is maximised.
    const b = max ? w.getNormalBounds() : w.getBounds();
    save({ x: b.x, y: b.y, width: b.width, height: b.height, max });
  };
  // Saved only when it is moved or resized, so that opening and closing can never make it creep.
  const moved = () => { if (now() - made < settle) return; clearTimeout(timer); timer = setTimeout(remember, wait); };
  for (const e of ['move', 'resize', 'maximize', 'unmaximize']) w.on(e, moved);
  for (const e of ['close', 'hide']) w.on(e, () => { if (timer) remember(); });
}
module.exports = { usable, options, keep };
