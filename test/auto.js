'use strict';
const os=require('os'),path=require('path'),fs=require('fs'),assert=require('assert');
process.env.CLAUDEHUB_DATA=fs.mkdtempSync(path.join(os.tmpdir(),'hub-auto-'));
const real=path.join(process.env.APPDATA,'ClaudeHub','state.json');
const st=JSON.parse(fs.readFileSync(real,'utf8')); fs.writeFileSync(path.join(process.env.CLAUDEHUB_DATA,'state.json'),JSON.stringify({accounts:st.accounts,projects:[],sessions:[],settings:st.settings}));
const store=require('../src/engine/store'),runner=require('../src/engine/runner');
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await runner.refreshAll(); await runner.enableDelegation();
  console.log('accounts:',store.state.accounts.map(a=>a.label+(a.signedIn?'':'(out)')).join(', '));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-auto-proj-')); const proj={id:store.uid(),name:'p',path:dir}; store.state.projects.push(proj);
  // 1) delegation across accounts
  const s=runner.createSession({projectId:proj.id,modelMode:'sonnet',permission:'acceptEdits'});
  await runner.send(s.id,'Use the mcp__hub__delegate_task tool twice in the SAME message so both run in parallel: task 1 (title "Write alpha file", model haiku): create a.txt containing ALPHA in the current folder. Task 2 (title "Write beta file", model haiku): create b.txt containing BETA. Then reply with one line saying which accounts ran them.');
  await sleep(500);
  const dels=store.state.sessions.filter(x=>x.parentId===s.id&&x.kind==='delegate');
  console.log('delegates:',dels.map(d=>`${d.title} -> ${(store.account(d.accountId)||{}).label} ${d.status}`).join(' | '));
  console.log('files:',fs.readdirSync(dir).join(','));
  console.log('title:',s.title);
  const txt=store.readEvents(s.id).filter(e=>e.k==='text').map(e=>e.text).join(' ').slice(-300); console.log('parent said:',txt);
  assert.strictEqual(dels.length,2,'two delegates'); assert.ok(fs.existsSync(path.join(dir,'a.txt'))&&fs.existsSync(path.join(dir,'b.txt')),'files written');
  // 2) built-in subagent becomes its own session
  const t=runner.createSession({projectId:proj.id,modelMode:'haiku',permission:'plan'});
  await runner.send(t.id,'Use the Task tool with a general-purpose subagent (description "Count the files") to list the files in the current folder, then tell me how many there are.');
  await sleep(500);
  const subs=store.state.sessions.filter(x=>x.parentId===t.id&&x.kind==='subagent');
  console.log('subagents:',subs.map(x=>`${x.title} ${x.status} events=${store.readEvents(x.id).length}`).join(' | '));
  assert.ok(subs.length>=1,'subagent session created'); assert.ok(store.readEvents(subs[0].id).length>2,'subagent has its own transcript');
  await sleep(20000); console.log('titles now:',JSON.stringify(s.title),JSON.stringify(t.title));
  assert.ok(!/^Use the/.test(s.title),'auto title replaced prompt');
  console.log('AUTO OK'); process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
