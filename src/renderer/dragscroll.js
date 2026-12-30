'use strict';
// While something is dragged in the chat list, the list scrolls by itself when the pointer is near its top or bottom edge,
// or beyond it: anywhere above the list (the filter chips, the search box, the buttons) scrolls up, anywhere below scrolls
// down. The browser's own scrolling only worked in a strip a few pixels high and stopped when the mouse stood still.
// speed(): pixels per second for a pointer at y. Faster the further past the edge, so a section just out of view is easy to hit.
const DragScroll = (() => {
  const EDGE = 56, SLOW = 220, FAST = 1500;
  function speed(y, top, bottom) {
    const edge = Math.min(EDGE, (bottom - top) / 3);
    const up = top + edge - y, down = y - (bottom - edge);
    const run = (d) => SLOW + (FAST - SLOW) * Math.min(1, Math.max(0, d) / (edge * 2.5));
    return up > 0 ? -run(up) : down > 0 ? run(down) : 0;
  }
  // list: the scrolling element. active(): is a drag of ours going on. Returns stop().
  function attach(list, active, doc = document, raf = requestAnimationFrame, now = () => performance.now()) {
    let y = null, t = 0, going = false, left = 0; // left: the part of a pixel not scrolled yet
    const stop = () => { y = null; going = false; left = 0; };
    const step = () => {
      if (y == null || !active()) return stop();
      const r = list.getBoundingClientRect(), n = now(), v = speed(y, r.top, r.bottom), dt = Math.min(50, n - t); t = n;
      if (v) { left += v * dt / 1000; const px = Math.trunc(left); if (px) { left -= px; list.scrollTop += px; } } else left = 0;
      raf(step);
    };
    doc.addEventListener('dragover', (e) => {
      if (!active()) return;
      const r = list.getBoundingClientRect();
      if (e.clientX < r.left - 40 || e.clientX > r.right + 40) { y = null; return; } // over the chat, not the list
      y = e.clientY; if (!going) { going = true; t = now(); raf(step); }
    }, true);
    for (const ev of ['dragend', 'drop']) doc.addEventListener(ev, stop, true);
    doc.addEventListener('dragleave', (e) => { if (!e.relatedTarget) y = null; }, true); // left the window
    return stop;
  }
  return { speed, attach };
})();
if (typeof module !== 'undefined') module.exports = DragScroll;
