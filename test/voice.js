'use strict';
const fs=require('fs'); const voice=require('../src/engine/voice');
const pcm=fs.readFileSync(process.argv[2]).subarray(44); const t0=Date.now();
voice.on('status',s=>console.log('status',JSON.stringify(s),((Date.now()-t0)/1000).toFixed(1)+'s'));
voice.on('partial',t=>console.log('partial:',t));
voice.on('error',e=>{console.log('ERROR',e);process.exit(1)});
voice.on('final',t=>{console.log('FINAL:',t,((Date.now()-t0)/1000).toFixed(1)+'s');voice.unload();setTimeout(()=>process.exit(0),2000)});
voice.start(); let off=0; const step=3200*2; // 0.2s chunks in real time
const iv=setInterval(()=>{ if(off>=pcm.length){clearInterval(iv); voice.stop(); return;} voice.push(pcm.subarray(off,off+step)); off+=step; },200);
