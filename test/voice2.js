'use strict';
const fs=require('fs'); const voice=require('../src/engine/voice');
const pcm=fs.readFileSync(process.argv[2]).subarray(44); let t0=Date.now(), round=0;
voice.on('status',s=>console.log('status',s.state,((Date.now()-t0)/1000).toFixed(1)+'s'));
voice.on('partial',t=>console.log('  partial @'+((Date.now()-t0)/1000).toFixed(1)+'s:',t.slice(0,70)));
voice.on('error',e=>{console.log('ERROR',e);process.exit(1)});
voice.on('final',t=>{console.log(`FINAL round ${round} (${((Date.now()-tEnd)/1000).toFixed(2)}s after speech ended):`,t); if(++round<2) play(); else {voice.unload();setTimeout(()=>process.exit(0),1500)}});
let tEnd=0;
function play(){ voice.start(); let off=0; const step=6400;
  const iv=setInterval(()=>{ if(off>=pcm.length){clearInterval(iv); tEnd=Date.now(); voice.stop(); return;} voice.push(pcm.subarray(off,off+step)); off+=step; },200); }
voice.ensureWorker(); voice.once('status',()=>{}); setTimeout(play,12000);
