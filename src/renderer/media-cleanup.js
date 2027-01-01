'use strict';
(() => {
  if (!window.hub?.mediaCleanup || window.HUB_REMOTE) return;
  const el = id => document.getElementById(id);
  const dialog = el('mediaCleanup'), rows = el('mcRows'), apply = el('mcApply');
  const chosen = new Map();
  let held = false, purge = false, busy = false, data = { items:[] };
  function update() {
    const size = [...chosen.values()].reduce((sum, i) => sum+i.size,0);
    el('mcTotal').textContent = chosen.size + ' selected' + (size ? ' · '+fmtSize(size) : '');
    apply.disabled = busy || !!data.blocked || !chosen.size || chosen.size > (purge ? 5 : 100);
    el('mcPurge').hidden = !held;
    el('mcPurge').disabled = busy;
    el('mcPurge').setAttribute('aria-pressed',String(purge));
    el('mcWarning').hidden = !purge;
    apply.className = purge ? 'btn danger' : 'btn';
    apply.textContent = purge ? 'Permanently delete selected…' : held ? 'Restore selected' : 'Quarantine selected';
    for (const id of ['mcDrafts','mcHeld','mcRefresh']) el(id).disabled = busy;
  }
  function render() {
    rows.replaceChildren();
    chosen.clear();
    for (const item of data.items.filter(x => x.held === held)) {
      const row = document.createElement('label'), box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = false;
      box.disabled = !!data.blocked;
      box.onchange = () => { if (busy) { box.checked = chosen.has(item.id); return; } if (box.checked) chosen.set(item.id,item); else chosen.delete(item.id); update(); };
      row.append(box);
      if (!held) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.src = mediaUrl(item.path,true);
        row.append(img);
      }
      const desc = document.createElement('span'), title = document.createElement('strong'), meta = document.createElement('small');
      title.textContent = item.path;
      meta.textContent = [item.reason,item.title,fmtSize(item.size),new Date(item.time).toLocaleDateString()].join(' · ');
      desc.append(title,meta);
      row.append(desc);
      if (!held) {
        const open = document.createElement('button');
        open.className = 'btn'; open.textContent = 'Preview';
        open.onclick = e => { e.preventDefault(); window.hub.mediaOpen(item.path); };
        row.append(open);
      }
      rows.append(row);
    }
    if (!rows.children.length) rows.textContent = held ? 'Quarantine is empty.' : 'No eligible working files found.';
    el('mcDrafts').setAttribute('aria-pressed',String(!held));
    el('mcHeld').setAttribute('aria-pressed',String(held));
    update();
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    update();
    const msg = el('mcMessage');
    msg.textContent = 'Checking files and job status…';
    try {
      let summary = '';
      if (action !== 'scan') {
        const result = await window.hub.mediaCleanup(action,[...chosen.keys()]);
        if (result.error) throw Error(result.error);
        if (result.cancelled && !purge) { msg.textContent = 'Cancelled. Nothing changed.'; return; }
        summary = result.cancelled ? 'Cancelled. Nothing changed. ' :
          result.changed + (purge ? ' permanently deleted ('+(result.bytes || 0).toLocaleString()+' bytes). ' :
            held ? ' restored. ' : ' quarantined. ') + result.skipped.join(' · ');
        if (result.changed) reviewLoad(true).catch(() => {});
      }
      purge = false;
      data = await window.hub.mediaCleanup('scan');
      if (data.error) throw Error(data.error);
      msg.textContent = summary + (data.warning || '') + ' ' + (data.blocked || 'Review each file before selecting it.');
      render();
    } catch (e) {
      data = { items:[], blocked:true };
      chosen.clear(); rows.replaceChildren();
      msg.textContent = e.message + ' Refresh to try again.';
    } finally { busy = false; update(); }
  }
  el('rvCleanup').hidden = false;
  el('rvCleanup').onclick = () => { if (busy) return; purge = held = false; data = {items:[]}; render(); dialog.showModal(); run('scan'); };
  el('mcClose').onclick = () => dialog.close();
  el('mcRefresh').onclick = () => run('scan');
  el('mcDrafts').onclick = () => { purge = held = false; render(); };
  el('mcHeld').onclick = () => { purge = false; held = true; render(); };
  el('mcPurge').onclick = () => { if (held && !busy) { purge = !purge; render(); } };
  apply.onclick = async () => { if (purge && !await askHere('Permanently delete', { note: 'This cannot be undone.' })) return; return run(purge ? 'purge' : held ? 'restore' : 'hold'); };
})();
