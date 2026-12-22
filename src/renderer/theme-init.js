// Runs before the first paint: puts the chosen colour theme on the page so the window never flashes the wrong colours.
try { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'sky'; } catch (e) { document.documentElement.dataset.theme = 'sky'; }
