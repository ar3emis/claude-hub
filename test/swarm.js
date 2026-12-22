'use strict';
const os=require('os'),path=require('path'),fs=require('fs'),assert=require('assert');
process.env.CLAUDEHUB_DATA=fs.mkdtempSync(path.join(os.tmpdir(),'hub-sw-'));
const store=require('../src/engine/store'),runner=require('../src/engine/runner'),swarm=require('../src/engine/swarm');
(async()=>{
  store.seedAccounts(); const a=store.state.accounts[0]; await runner.refreshAccount(a);
  store.state.accounts.slice(1).forEach(x=>x.enabled=false);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-sw-proj-'));
  const proj={id:store.uid(),name:'p',path:dir}; store.state.projects.push(proj);
  const sw=await swarm.start({projectId:proj.id,goal:'Create two independent files: a.txt containing the word ALPHA and b.txt containing the word BETA. Nothing else.',workers:2,permission:'acceptEdits'});
  await new Promise(r=>{const f=(sid)=>{if(sid===sw.id){runner.off('turn-done',f);r();}};runner.on('turn-done',f);});
  const evs=store.readEvents(sw.id); console.log(evs.map(e=>e.k+(e.text?': '+e.text.slice(0,90):'')).join('\n'));
  console.log('files:',fs.readdirSync(dir)); 
  assert.ok(evs.some(e=>e.k==='swarm-plan'),'plan'); assert.ok(fs.existsSync(path.join(dir,'a.txt'))&&fs.existsSync(path.join(dir,'b.txt')),'files');
  console.log('children:',store.state.sessions.filter(s=>s.parentId===sw.id).map(s=>s.title+' '+s.status));
  console.log('SWARM OK'); process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
