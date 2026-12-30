'use strict';
// What a page in a Claude Hub window may use. Chromium asks 'clipboard-sanitized-write' for every navigator.clipboard.writeText:
// while it was missing here, each Copy button of the app silently did nothing (2026-12-30). Reading the clipboard is not allowed.
const COPY = 'clipboard-sanitized-write';
// The app's own page: dictation (no camera), video fullscreen, copying.
const own = (perm, details = {}) => perm === 'fullscreen' || perm === COPY || (perm === 'media' && !(details.mediaTypes || []).includes('video'));
// The window that shows another computer's hub.
const far = (perm) => ['media', 'notifications', 'fullscreen', COPY].includes(perm);
module.exports = { own, far, COPY };
