'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), os = require('os');
const { randomUUID } = require('crypto');
const cleanup = require('../src/engine/mediaCleanup');
const life = require('../src/engine/lifecycle');
const real = Date.now;
const day = 86400000;
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'hub-media-test-'));
  const s = {id:randomUUID(),title:'Demo',status:'idle',turnEndAt:real(),autoDone:true,disposable:true};
  const store = {DIR:root,SCRATCH:path.join(root,'chats'),state:{sessions:[s],settings:{}}};
  const review = {last:()=>null};
  const dir = path.join(root,'disposable',s.id,'media');
  const log = path.join(root,'sessions',s.id+'.jsonl');
  const write = (p,body='sample') => {fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,body);return p;};
  const media = name => write(path.join(dir,name));
  const event = obj => {fs.mkdirSync(path.dirname(log),{recursive:true});fs.appendFileSync(log,JSON.stringify(obj)+'\n');};
  let block = '';
  const restart = () => cleanup.create(store,review,()=>block);
  Date.now = () => real()+8*day;
  t.after(() => {
    Date.now = real;
    assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(os.tmpdir()));
    assert.match(path.basename(root),/^hub-media-test-[\w-]+$/);
    fs.rmSync(root,{recursive:true});
  });
  return {root,write,media,s,store,dir,event,review,restart,c:restart(),block:v=>{block=v;}};
}
const yes = async () => true;
test('contact sheets, confirmed Hub images and video command outputs only', async t => {
  const {root,write,store,event,c} = fixture(t);
  const stamp = real();
  const sheet = write(path.join(root,'manager','sheets','clip_'+stamp+'.jpg'));
  const img = write(path.join(root,'images','test.png'));
  const vid = write(path.join(store.SCRATCH,'test.mp4'));
  const outside = write(path.join(root,'user','input.mp4'));
  write(path.join(root,'manager','sheets','unrelated.jpg'));
  write(path.join(root,'images','personal.jpg'));
  write(path.join(store.SCRATCH,'stray.mp4'));
  function pair(id,name,input,text,isError=false) {
    event({k:'tool',id,name,input,t:stamp});
    event({k:'toolres',id,isError,text,t:real()});
  }
  pair('a','mcp__hub__generate_image',{},'Saved: '+img+'\nSize: 320x180');
  pair('b','Bash',{command:'ffmpeg -i file "'+vid+'"'},'');
  pair('c','Bash',{command:'ffmpeg -i file "'+outside+'"'},'');
  pair('d','Bash',{command:'ffmpeg -i file "'+write(path.join(store.SCRATCH,'failure.mp4'))+'"'},'',true);
  assert.deepEqual((await c.scan()).items.map(x=>x.path).sort(),[sheet,img,vid].sort());
});
test('deliveries, reviewed files, recent files, recovery, active and incomplete sessions are protected', async t => {
  const {c,s,media,review,store,event} = fixture(t);
  ['final.mp4','draft_backup.jpg','delivered.mov','checkpoint.png','source.webp','upload.mov','recover.png','audio.wav'].forEach(media);
  const shown = media('old.mp4');
  event({k:'text',text:'Sent '+shown});
  review.last = () => ({groups:[{items:[{path:marked,final:true}]}]});
  const marked = media('named.png');
  store.state.settings.reviewed = {[media('seen.gif')]:true};
  const only = media('draft.mov');
  for (const extra of [{bgPending:true},{autoDone:false},{recovering:true},{status:'running'},{queue:[{}]},{paused:true}]) {
    const prior = {...s};Object.assign(s,extra);
    assert.equal((await c.scan()).items.length,0);
    for (const k of Object.keys(s)) delete s[k];
    Object.assign(s,prior);
  }
  assert.deepEqual((await c.scan()).items.map(x=>x.path),[only]);
  Date.now = real;
  assert.equal((await c.scan()).items.length,0);
});
test('opaque review IDs, cancellation, new work and changed files block moves', async t => {
  const {media,c,block} = fixture(t);
  const file = media('draft.mp4');
  const id = (await c.scan()).items[0].id;
  await assert.rejects(c.apply([file],false,yes),/Review again/);
  assert.ok((await c.apply([id],false,async()=>false)).cancelled);
  assert.equal((await c.apply([id],false,async()=>{block('busy');return true;})).changed,0);
  block('');
  const fresh = (await c.scan()).items[0].id;
  fs.appendFileSync(file,' changed');
  assert.equal((await c.apply([fresh],false,yes)).changed,0);
  assert.equal(fs.readFileSync(file,'utf8'),'sample changed');
});
test('quarantine survives restart and restore refuses collisions', async t => {
  const {media,c,restart} = fixture(t);
  const file = media('draft.mp4');
  const id = (await c.scan()).items[0].id;
  assert.equal((await c.apply([id],false,yes)).changed,1);
  assert.ok(!fs.existsSync(file));
  const next = restart();
  const held = async () => (await next.scan()).items.find(x=>x.held).id;
  fs.writeFileSync(file,'new');
  assert.equal((await next.apply([await held()],true,yes)).changed,0);
  assert.equal(fs.readFileSync(file,'utf8'),'new');
  fs.unlinkSync(file);
  assert.equal((await next.apply([await held()],true,yes)).changed,1);
  assert.equal(fs.readFileSync(file,'utf8'),'sample');
});
test('junctions, hardlinks and automatic temp cleanup cannot remove media', async t => {
  const {dir,s,root,media,c,write} = fixture(t);
  const file = media('draft.jpg');
  fs.linkSync(file,path.join(root,'linked.jpg'));
  assert.equal((await c.scan()).items.length,0);
  fs.unlinkSync(path.join(root,'linked.jpg'));
  assert.equal(life.cleanup(root,s,[],null),false);
  fs.renameSync(dir,dir+'-safe');
  fs.symlinkSync(dir+'-safe',dir,'junction');
  assert.equal((await c.scan()).items.length,0);
  fs.unlinkSync(dir);
  const video = write(path.join(path.dirname(dir),'draft.mp4'));
  assert.equal(life.cleanup(root,s,[],null),false);
  assert.ok(fs.existsSync(video));
});
test('stale process snapshots, running workers and live reservations block quarantine', () => {
  const store={state:{sessions:[]}}, runner={procs:new Map()}, pt={snapAt:real(),list:()=>[]};
  assert.equal(cleanup.blocked(store,runner,pt,{holder:null},0),'');
  assert.ok(cleanup.blocked(store,runner,pt,{holder:{}},0));
  assert.ok(cleanup.blocked(store,runner,pt,null,0));
  assert.ok(cleanup.blocked(store,runner,{...pt,snapAt:0},{holder:null},0));
  assert.ok(cleanup.blocked(store,runner,{...pt,list:()=>[{}]},{holder:null},0));
  assert.ok(cleanup.blocked(store,runner,pt,{holder:null},1));
});
test('a late delivery or keep marker protects a previously selected draft', async t => {
  const {c,media,event,write,root,s} = fixture(t);
  const file = media('rough.mov');
  const id = (await c.scan()).items[0].id;
  event({k:'result',text:'Delivered '+file});
  assert.equal((await c.apply([id],false,yes)).changed,0);
  assert.ok(fs.existsSync(file));
  media('second.mp4');
  write(path.join(root,'disposable',s.id,'README_KEEP.txt'));
  assert.equal((await c.scan()).items.length,0);
});
test('broken session history fails closed without preventing restore', async t => {
  const {c,media,write,root,s} = fixture(t);
  const file = media('rough.mov');
  const id = (await c.scan()).items[0].id;
  assert.equal((await c.apply([id],false,yes)).changed,1);
  media('newer.mp4');
  write(path.join(root,'sessions',s.id+'.jsonl'),'{');
  const scan = await c.scan();
  assert.ok(scan.warning);
  assert.equal(scan.items.length,1);
  assert.equal((await c.apply([scan.items[0].id],true,yes)).changed,1);
  assert.ok(fs.existsSync(file));
});
test('desktop review starts unselected, sends only reviewed IDs and resets selection on tab switch', async () => {
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname,'../src/renderer/index.html'),'utf8');
  const node = () => ({ children:[], append(...nodes){this.children.push(...nodes);},
    replaceChildren(){this.children=[];}, setAttribute(){}, showModal(){} });
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],node()]));
  const calls = [];
  const api = async (op,ids) => {
    calls.push([op,ids]);
    if (op !== 'scan') return {cancelled:true};
    return { items:[{id:'a',path:'draft.mov',held:false,time:0,size:67},{id:'b',path:'image.png',held:true,time:0,size:54}] };
  };
  const document = {getElementById:id=>elements[id],createElement:node};
  const source = fs.readFileSync(path.join(__dirname,'../src/renderer/media-cleanup.js'),'utf8');
  vm.runInNewContext(source, {document,window:{hub:{mediaCleanup:api}},fmtSize:String, mediaUrl:String});
  elements.rvCleanup.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(elements.mcApply.disabled);
  assert.equal(elements.mcRows.children.length,1);
  const box = elements.mcRows.children[0].children[0];
  box.checked=true;
  box.onchange();
  assert.equal(elements.mcApply.disabled,false);
  await elements.mcApply.onclick();
  assert.equal(calls[1][0],'hold');
  assert.equal(calls[1][1].join(),'a');
  elements.mcHeld.onclick();
  assert.ok(elements.mcApply.disabled);
  assert.equal(elements.mcApply.textContent,'Restore selected');
  const select = () => { const b=elements.mcRows.children[0].children[0]; b.checked=true; b.onchange(); };
  select();
  elements.mcPurge.onclick();
  assert.equal(elements.mcRows.children[0].children[0].checked,false);
  assert.ok(elements.mcApply.disabled);
  assert.equal(elements.mcWarning.hidden,false);
  select();
  await elements.mcApply.onclick();
  assert.equal(calls[2][0],'purge');
  assert.equal(calls[2][1].join(),'b');
  assert.ok(elements.mcApply.disabled);
  assert.equal(elements.mcApply.textContent,'Restore selected');
});
async function quarantine(c) {
  const ids = (await c.scan()).items.filter(x=>!x.held).map(x=>x.id);
  assert.equal((await c.apply(ids,false,yes)).changed,ids.length);
  return (await c.scan()).items.filter(x=>x.held);
}
test('permanent purge removes only confirmed payload and journal, leaving Restore available', async t => {
  const {media,c,root} = fixture(t);
  const a=media('test-draft.mp4'), b=media('other.jpg');
  const rows=await quarantine(c);
  const selected = rows.find(r=>r.path===a);
  const res = await c.purge([selected.id], async details => {
    assert.equal(details.length,1);
    assert.equal(details[0].path,a);
    assert.equal(details[0].size,6);
    assert.ok(fs.existsSync(details[0].payload));
    return true;
  });
  assert.deepEqual(res,{changed:1,bytes:6,skipped:[]});
  assert.equal(fs.readdirSync(path.join(root,'media-quarantine')).length,2);
  const left=(await c.scan()).items;
  assert.equal(left.length,1);
  assert.equal(left[0].path,b);
  assert.equal((await c.apply([left[0].id],true,yes)).changed,1);
  assert.equal(fs.readFileSync(b,'utf8'),'sample');
});
test('purge rejects raw paths, working files, duplicates, stale IDs and replay after cancellation', async t => {
  const {media,c} = fixture(t);
  const original = media('rough.mp4');
  const working = (await c.scan()).items[0];
  const never = async () => assert.fail('unexpected confirmation');
  for (const ids of [[],[original],[working.id],['../escape'],Array(6).fill('a')])
    await assert.rejects(c.purge(ids,never),/Select/);
  const [r] = await quarantine(c);
  await assert.rejects(c.purge([r.id,r.id],never),/Select/);
  let payload;
  const cancelled = await c.purge([r.id],async rows => {
    payload = rows[0].payload;
    await assert.rejects(c.purge([r.id],yes),/Select/);
    return false;
  });
  assert.ok(cancelled.cancelled);
  await assert.rejects(c.purge([r.id],yes),/Select/);
  assert.ok(fs.existsSync(payload));
  const id=(await c.scan()).items[0].id;
  assert.ok((await c.purge([id],async()=>1)).cancelled);
  assert.ok(fs.existsSync(payload));
});
for (const race of ['job','new delivery','lost owner','keep marker','reviewed','path reused','payload swap','hard link','journal rewrite','parent junction']) {
  test('purge fails closed during confirmation — '+race, async t => {
    const {c,media,s,root,block,event,dir,write,store} = fixture(t);
    const orig = media('render.png');
    const [r] = await quarantine(c);
    let payload;
    const res = await c.purge([r.id], async ([row]) => {
      payload = row.payload;
      switch(race) {
        case 'job': block('new work'); break;
        case 'new delivery': event({k:'result',text:'Sent '+orig}); break;
        case 'lost owner': s.disposable=false; break;
        case 'keep marker': write(path.join(dir,'README_KEEP.txt')); break;
        case 'reviewed': store.state.settings.reviewed = {[orig]:true}; break;
        case 'path reused': write(orig,'replacement'); break;
        case 'payload swap': fs.renameSync(payload,payload+'.original'); write(payload,'sample'); break;
        case 'hard link': fs.linkSync(payload,path.join(root,'link')); break;
        case 'journal rewrite': fs.appendFileSync(payload.replace(/\.held$/,'.json'),' '); break;
        case 'parent junction':
          fs.renameSync(dir,dir+'-real');
          fs.symlinkSync(dir+'-real',dir,'junction'); break;
      }
      return true;
    });
    assert.equal(res.changed,0);
    assert.equal(res.skipped.length,1);
    assert.equal(fs.readFileSync(payload,'utf8'),'sample');
    if (race==='parent junction') fs.unlinkSync(dir);
    if (race==='path reused') assert.equal(fs.readFileSync(orig,'utf8'),'replacement');
  });
}
test('purge rechecks workers while Windows holds the exact payload and journal', async t => {
  const {store,c,media,review}=fixture(t);
  media('old clip.mp4');
  await quarantine(c);
  let status='', payload, locked=false;
  const other = cleanup.create(store,review,()=>status,async () => {
    try { fs.renameSync(payload,payload+'.swapped'); } catch(e) { locked = ['EBUSY','EPERM','EACCES'].includes(e.code); }
    status='Worker started';
  });
  const [item]=(await other.scan()).items;
  const res = await other.purge([item.id],async rows=>{payload=rows[0].payload;return true;});
  assert.ok(locked);
  assert.equal(res.changed,0);
  assert.match(res.skipped[0],/Worker started/);
  assert.ok(fs.existsSync(payload));
});
test('out-of-root journals and vault junctions cannot authorize permanent deletion', async t => {
  const {root,c,media}=fixture(t);
  media('test.jpg');
  await quarantine(c);
  const vault = path.join(root,'media-quarantine');
  const journal = path.join(vault,fs.readdirSync(vault).find(n=>n.endsWith('.json')));
  const initial = fs.readFileSync(journal,'utf8');
  const obj=JSON.parse(initial);
  for (const p of [path.join(root,'outside.jpg'),obj.path+':stream.jpg',path.dirname(obj.path)+'\\..\\fake.jpg']) {
    fs.writeFileSync(journal,JSON.stringify({...obj,path:p}));
    assert.equal((await c.scan()).items.length,0);
  }
  fs.writeFileSync(journal,initial);
  const [row]=(await c.scan()).items;
  const res = await c.purge([row.id],async ()=>{
    fs.renameSync(vault,vault+'-real');
    fs.symlinkSync(vault+'-real',vault,'junction');
    return true;
  });
  assert.equal(res.changed,0);
  assert.equal(fs.readdirSync(vault+'-real').length,2);
  fs.unlinkSync(vault);
});
test('each file in a confirmed batch gets its own fresh worker check', async t => {
  const {c,media,store,review}=fixture(t);
  media('clip-a.mp4'); media('clip-b.mp4');
  await quarantine(c);
  let checks=0;
  const afterRestart = cleanup.create(store,review,()=>checks>1 ? 'New worker' : '',async()=>{checks++;});
  const items=(await afterRestart.scan()).items;
  const res=await afterRestart.purge(items.map(x=>x.id),yes);
  assert.equal(checks,2);
  assert.equal(res.changed,1);
  assert.match(res.skipped[0],/New worker/);
  const left=(await afterRestart.scan()).items;
  assert.equal(left.length,1);
  assert.equal(left[0].path,items[1].path);
});
test('missing generation evidence and a changed journal before review remain protected', async t => {
  const {c,media,store,root}=fixture(t);
  media('draft.png');
  await quarantine(c);
  const vault=path.join(root,'media-quarantine');
  const journal=path.join(vault,fs.readdirSync(vault).find(n=>n.endsWith('.json')));
  const row=JSON.parse(fs.readFileSync(journal,'utf8'));
  fs.mkdirSync(store.SCRATCH,{recursive:true});
  row.path=path.join(store.SCRATCH,'user.png');
  row.reason='Hub FFmpeg output';
  fs.writeFileSync(journal,JSON.stringify(row));
  const id=(await c.scan()).items[0].id;
  const res=await c.purge([id],yes);
  assert.equal(res.changed,0);
  assert.match(res.skipped[0],/ownership/);
  assert.equal(fs.readdirSync(vault).length,2);
});
