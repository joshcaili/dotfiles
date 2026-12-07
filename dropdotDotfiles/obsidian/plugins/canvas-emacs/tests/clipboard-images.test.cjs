const {test}=require('node:test');
const assert=require('node:assert/strict');
const {importClipboardImage,MAX_IMAGE_BYTES}=require('../plugin/canvas-emacs-images');

test('clipboard import uses Obsidian attachment settings and embeds source-relative encoded paths',async()=>{
  const bytes=new Uint8Array([137,80,78,71]).buffer,calls=[];
  const app={fileManager:{getAvailablePathForAttachment:async(name,source)=>{
    calls.push({name,source});return 'Attachments/My image (1).png';
  }},vault:{createBinary:async(path,data)=>{calls.push({path,data});return {path};}}};
  const text=await importClipboardImage(app,{file:{path:'Notes/Original.md'}},{mime:'image/png',bytes});
  assert.match(calls[0].name,/^Pasted image .+\.png$/);assert.equal(calls[0].source,'Notes/Original.md');
  assert.equal(calls[1].data,bytes);
  assert.equal(text,'![](../Attachments/My%20image%20%281%29.png)');
  calls.length=0;
  await importClipboardImage(app,{canvas:{view:{file:{path:'Canvases/Map.canvas'}}}},{mime:'image/jpeg',bytes});
  assert.equal(calls[0].source,'Canvases/Map.canvas');assert.match(calls[0].name,/\.jpg$/);
});

test('invalid or late image imports do not write attachments',async()=>{
  let writes=0;
  const app={fileManager:{getAvailablePathForAttachment:async()=> 'image.png'},vault:{createBinary:async()=>{writes++;}}};
  for(const image of [{mime:'text/html',bytes:new ArrayBuffer(4)}, {mime:'image/png',bytes:new ArrayBuffer(0)},
    {mime:'image/png',bytes:new ArrayBuffer(MAX_IMAGE_BYTES+1)},{mime:'image/png',bytes:[1,2]}])
    await assert.rejects(importClipboardImage(app,{},image),/supported image/);
  await assert.rejects(importClipboardImage(app,{closed:true,canvas:{}},{mime:'image/png',bytes:new ArrayBuffer(4)}),/closed/);
  assert.equal(writes,0);
});
