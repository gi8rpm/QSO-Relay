'use strict';
// Helpers shared by the main window and the lookup pop-out.
const $ = (s, r = document) => r.querySelector(s);
// Small element builder. Text always goes in as text, never as markup.
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && !k.startsWith('aria') && k !== 'list') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return n;
}
const niceDate = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const niceTime = (t) => `${t.slice(0, 2)}:${t.slice(2, 4)}${t.length > 4 ? `:${t.slice(4, 6)}` : ''}`;
const call = (...a) => window.relay.call(...a);
