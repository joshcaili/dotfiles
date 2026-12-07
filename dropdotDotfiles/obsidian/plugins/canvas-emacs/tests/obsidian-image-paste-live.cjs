// Disposable real-Obsidian paste check. Does not modify the system clipboard.
const assert = require('node:assert/strict');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const exec=promisify(execFile), delay=ms=>new Promise(r=>setTimeout(r,ms));
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB2kAAAAASUVORK5CYII=';
async function evaluate(code){
  const {stdout}=await exec('/opt/homebrew/bin/obsidian',['vault=SharedVault','eval',`code=${code}`],{timeout:30000});
  const value=stdout.trim().replace(/^[\s\S]*=> /,'');
  if(value.startsWith('Error'))throw Error(value);
  return JSON.parse(value);
}
async function waitFor(code){
  for(let n=0;n<60;n++){const result=await evaluate(code);if(result)return result;await delay(200);}
  throw Error('Live image-paste condition timed out');
}
const frameCode=code=>`(()=>{const p=window.__canvasImagePasteCheck,e=p.leaf.view.containerEl.querySelector('.canvas-emacs-editor iframe');if(!e)throw Error('Missing editor');const origin=new URL(e.src).origin;const f=require('@electron/remote').getCurrentWebContents().mainFrame.framesInSubtree.find(f=>f.url.startsWith(origin+'/editor.html'));if(!f)throw Error('Missing editor browsing context');return f.executeJavaScript(${JSON.stringify(code)});})()`;
const pasteCode=close=>`(()=>{
  const bytes=Uint8Array.from(atob('${png}'),c=>c.charCodeAt(0));
  const transfer=new DataTransfer();transfer.items.add(new File([bytes],'clipboard.png',{type:'image/png'}));
  const input=document.querySelector('textarea');
  input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
  ${close?"input.dispatchEvent(new KeyboardEvent('keydown',{key:'g',ctrlKey:true,bubbles:true,cancelable:true}));":""}
  return true;
})()`;
(async()=>{
  let created=false;
  try{
    await evaluate(`(async()=>{const prior=app.workspace.activeLeaf,path='Canvas image paste check '+Date.now()+'.canvas',file=await app.vault.create(path,JSON.stringify({nodes:[{id:'image-check',type:'text',text:['# Image paste','',''].join(String.fromCharCode(10)),x:0,y:0,width:650,height:500}],edges:[]}));const leaf=app.workspace.getLeaf('tab');await leaf.openFile(file);app.workspace.setActiveLeaf(leaf,{focus:true});window.__canvasImagePasteCheck={prior,leaf,file};return JSON.stringify(true);})()`);
    created=true;
    await evaluate(`(async()=>{const p=window.__canvasImagePasteCheck,c=p.leaf.view.canvas,n=c.nodes.get('image-check');c.selectOnly(n);c.zoomToFit();for(let i=0;i<100&&!n.nodeEl.querySelector('.canvas-node-content')?.isConnected;i++)await new Promise(r=>setTimeout(r,50));app.commands.executeCommandById('canvas-emacs:canvas-emacs-edit-node');return JSON.stringify(true);})()`);
    await waitFor(`JSON.stringify(window.__canvasImagePasteCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor')?.dataset.displayLive==='true')`);
    console.log('Editor ready.');
    await evaluate(`(async()=>JSON.stringify(await ${frameCode(pasteCode(false))}))()`);
    console.log('PNG paste dispatched.');
    await waitFor(`JSON.stringify(window.__canvasImagePasteCheck.leaf.view.canvas.nodes.get('image-check').getData().text.includes('![]('))`);
    console.log('Image embed autosaved.');
    await evaluate(`(async()=>JSON.stringify(await ${frameCode("(()=>{document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'G',shiftKey:true,bubbles:true,cancelable:true}));return true;})()")}))()`);
    await waitFor(`(async()=>JSON.stringify(await ${frameCode("!!document.querySelector('.emacs-image')?.complete && document.querySelector('.emacs-image')?.naturalWidth===1")}))()`);
    console.log('Clipboard PNG saved to vault, inserted, autosaved, and decoded in the real embedded editor.');
    await evaluate(`(async()=>JSON.stringify(await ${frameCode(pasteCode(true))}))()`);
    await waitFor(`JSON.stringify(!window.__canvasImagePasteCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor'))`);
    await waitFor(`(async()=>{const p=window.__canvasImagePasteCheck;return JSON.stringify(JSON.parse(await app.vault.read(p.file)).nodes[0].text===p.leaf.view.canvas.nodes.get('image-check').getData().text);})()`);
    const result=await evaluate(`(async()=>{const p=window.__canvasImagePasteCheck,text=p.leaf.view.canvas.nodes.get('image-check').getData().text,disk=JSON.parse(await app.vault.read(p.file)).nodes[0].text,paths=[...text.matchAll(/!\\[\\]\\(([^)]+)\\)/g)].map(m=>require('path').posix.normalize(require('path').posix.join(require('path').posix.dirname(p.file.path),decodeURIComponent(m[1]))));p.images=paths;const valid=[];for(const path of paths){const file=app.vault.getAbstractFileByPath(path);valid.push(file&&Buffer.from(await app.vault.readBinary(file)).toString('base64')==='${png}');}return JSON.stringify({images:paths.length,unique:new Set(paths).size,valid,saved:text===disk});})()`);
    assert.equal(result.images,2);assert.equal(result.unique,2);assert.deepEqual(result.valid,[true,true]);assert.equal(result.saved,true);
    console.log('Immediate Close waited for the second image; both distinct attachments and embeds survived saving.');
  }finally{
    if(created)await evaluate(`(async()=>{const p=window.__canvasImagePasteCheck;const text=p.leaf.view.canvas.nodes.get('image-check')?.getData().text||'',paths=p.images||[...text.matchAll(/!\\[\\]\\(([^)]+)\\)/g)].map(m=>require('path').posix.normalize(require('path').posix.join(require('path').posix.dirname(p.file.path),decodeURIComponent(m[1]))));p.leaf.detach();app.workspace.setActiveLeaf(p.prior,{focus:true});await new Promise(r=>setTimeout(r,1000));for(const path of [p.file.path,...paths]){const f=app.vault.getAbstractFileByPath(path);if(f)await app.vault.trash(f,true);}delete window.__canvasImagePasteCheck;return JSON.stringify(true);})()`);
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
