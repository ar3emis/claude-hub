'use strict';
// Markdown for the voice companion's chat window: what she shows. Everything is escaped before any tag is added.
(() => {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const inline = (s) => esc(s).split(/(`[^`]+`)/).map((p, i) => (i % 2 ? `<code>${p.slice(1, -1)}</code>` : p
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>').replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>'))).join('');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const LI = /^\s*([-*+]|\d+[.)])\s+/, SEP = /^\s*\|?[\s:|-]*-[\s:|-]*$/;
  function md(text) {
    const L = String(text || '').replace(/\r/g, '').split('\n'), out = []; let i = 0, m;
    while (i < L.length) {
      const l = L[i];
      if (/^\s*```/.test(l)) { const c = []; for (i++; i < L.length && !/^\s*```/.test(L[i]); i++) c.push(L[i]); i++; out.push(`<pre><code>${esc(c.join('\n'))}</code></pre>`); continue; }
      if (!l.trim()) { i++; continue; }
      if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) { const h = m[1].length < 3 ? 'h3' : 'h4'; out.push(`<${h}>${inline(m[2])}</${h}>`); i++; continue; }
      if (l.includes('|') && SEP.test(L[i + 1] || '')) { const head = cells(l), rows = []; for (i += 2; i < L.length && L[i].includes('|'); i++) rows.push(cells(L[i])); out.push(`<table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`); continue; }
      if (LI.test(l)) { const num = /^\s*(\d+)/.exec(l), items = []; while (i < L.length && LI.test(L[i])) items.push(L[i++]); const t = num ? 'ol' : 'ul'; out.push(`<${t}${num && +num[1] !== 1 ? ` start="${+num[1]}"` : ''}>${items.map((x) => `<li${/^\s{2,}/.test(x) ? ' style="margin-left:18px"' : ''}>${inline(x.replace(LI, ''))}</li>`).join('')}</${t}>`); continue; }
      const p = [l]; for (i++; i < L.length && L[i].trim() && !LI.test(L[i]) && !/^\s*(```|#{1,6}\s)/.test(L[i]) && !(L[i].includes('|') && SEP.test(L[i + 1] || '')); i++) p.push(L[i]);
      out.push(`<p>${p.map(inline).join('<br>')}</p>`);
    }
    return out.join('');
  }
  if (typeof module !== 'undefined') module.exports = md; else window.md = md;
})();
