'use strict';
// Offline: media links written as file:/// links give the real path on disk, for the chat's own reader (taken from app.js).
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (from, to) => { const i = src.indexOf(from); assert.ok(i >= 0, from); return src.slice(i, src.indexOf(to, i)); };
const list = new Function(cut('const MEDIA_RX', 'function mediaStrip') + cut('function mediaList', 'function mountInlineVideo') + '; return mediaList;')();
assert.deepStrictEqual(list('Made: [v54_4K.mp4](file:///A:/work/v54/v54_4K.mp4) and [x](file:///D:/Apps/share/Rigging%20demo%20v54%201080p.mp4).'),
  ['A:\\work\\v54\\v54_4K.mp4', 'D:\\Apps\\share\\Rigging demo v54 1080p.mp4']);
assert.deepStrictEqual(list('`A:\\\\h3d\\\\a.mp4` C:/x y/b.png "D:\\z\\50%20off.png"'), ['A:\\h3d\\a.mp4', 'C:\\x y\\b.png', 'D:\\z\\50%20off.png']);
console.log('MEDIAPATH OK');
