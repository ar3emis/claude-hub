'use strict';
const os=require('os'),path=require('path'),fs=require('fs'),assert=require('assert');
process.env.CLAUDEHUB_DATA=fs.mkdtempSync(path.join(os.tmpdir(),'hub-x-'));
const store=require('../src/engine/store'),runner=require('../src/engine/runner'),swarm=require('../src/engine/swarm');
const text=(sid)=>store.readEvents(sid).filter(e=>e.k==='text').map(e=>e.text).join(' ');
(async()=>{
  store.seedAccounts(); await runner.refreshAll();
  for(const a of store.state.accounts) console.log(a.label,a.signedIn,a.email,a.usage&&a.usage.five?Math.round(a.usage.five.pct)+'%/'+Math.round(a.usage.week.pct)+'%':a.usage&&a.usage.error);
  const ok=store.state.accounts.filter(a=>a.signedIn); assert.ok(ok.length>=2,'need 2+ signed in');
  const proj={id:store.uid(),name:'p',path:os.tmpdir()}; store.state.projects.push(proj);
  const s=runner.createSession({projectId:proj.id,modelMode:'haiku',permission:'plan',accountMode:ok[0].id});
  await runner.send(s.id,'Remember the secret word MANGO. Reply only: noted');
  // cross-account fork
  const f=await runner.fork(s.id,{accountId:ok[1].id});
  await runner.send(f.id,'What was the secret word? One word.');
  console.log('fork on',store.account(f.accountId).label,':',text(f.id)); assert.ok(/mango/i.test(text(f.id)),'fork context');
  // move
  await runner.moveTo(s.id,ok[1].id,'test');
  await runner.send(s.id,'Secret word again? One word.');
  console.log('moved to',store.account(s.accountId).label,':',text(s.id)); assert.ok(/mango/i.test(text(s.id).split('noted').pop()),'move context');
  // failover: put account in cooldown, auto session must hop
  const g=runner.createSession({projectId:proj.id,modelMode:'haiku',permission:'plan',accountMode:'auto'});
  await runner.send(g.id,'Remember word KIWI. Reply: noted');
  const first=store.account(g.accountId); first.cooldownUntil=Date.now()+3600e3;
  await runner.send(g.id,'What was the word? One word.');
  console.log('failover',first.label,'->',store.account(g.accountId).label,':',text(g.id)); assert.notStrictEqual(g.accountId,first.id); assert.ok(/kiwi/i.test(text(g.id)));
  first.cooldownUntil=0;
  // swarm across accounts
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-x-proj-'));
  const proj2={id:store.uid(),name:'p2',path:dir}; store.state.projects.push(proj2);
  const sw=await swarm.start({projectId:proj2.id,goal:'Create three independent files: a.txt containing ALPHA, b.txt containing BETA, c.txt containing GAMMA. Nothing else.',workers:3,permission:'acceptEdits'});
  await new Promise(r=>{const h=(sid)=>{if(sid===sw.id){runner.off('turn-done',h);r();}};runner.on('turn-done',h);});
  const kids=store.state.sessions.filter(x=>x.parentId===sw.id);
  console.log('swarm accounts:',kids.map(k=>k.title+' -> '+(store.account(k.accountId)||{}).label).join('; '),fs.readdirSync(dir));
  console.log('CROSS OK'); process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
