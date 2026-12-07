// Foreground Obsidian check: only a disposable Canvas is changed.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');
const exec = promisify(execFile);
async function evaluate(code) {
  const { stdout, stderr } = await exec('/opt/homebrew/bin/obsidian', ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 30000 });
  if (stderr) throw new Error(stderr);
  return JSON.parse(stdout.trim().replace(/^=>\s*/, ''));
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForEditor() {
  for (let i = 0; i < 100; i++) {
    const state = await evaluate(`(()=>{const s=window.__canvasCreationCheck,c=s.leaf.view.canvas,n=c.nodes.get(s.id),e=n?.nodeEl.querySelector('.canvas-emacs-editor');return JSON.stringify({live:e?.dataset.displayLive,editing:n?.isEditing,nativeEditor:!!n?.nodeEl.querySelector('.cm-editor'),text:n?.getData().text,connected:n?.nodeEl.isConnected,content:!!n?.nodeEl.querySelector('.canvas-node-content'),selected:c.selection.has(n),hidden:document.hidden,notices:[...document.querySelectorAll('.notice')].map(n=>n.textContent)});})()`);
    if (state.live === 'true') return state;
    if (i === 99) throw new Error('Creation did not open Emacs: '+JSON.stringify(state));
    await delay(200);
  }
}
async function closeEditor() {
  await evaluate(`(()=>{const s=window.__canvasCreationCheck; const e=s.leaf.view.containerEl.querySelector('.canvas-emacs-editor'),f=e.querySelector('iframe');window.dispatchEvent(new MessageEvent('message',{source:f.contentWindow,origin:new URL(f.src).origin,data:{type:'canvas-emacs-close',id:e.dataset.sessionId,generation:Number(e.dataset.generation)}}));return JSON.stringify(true);})()`);
  for (let i=0;i<80;i++) {
    if(await evaluate(`JSON.stringify(!window.__canvasCreationCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor'))`)) return;
    await delay(100);
  }
  throw new Error('The test editor did not close');
}
(async()=>{
  let created=false;
  try {
    await evaluate(`(async()=>{const prior=app.workspace.activeLeaf,file=await app.vault.create('Canvas Emacs Creation Check '+Date.now()+'.canvas',JSON.stringify({nodes:[],edges:[]}));const leaf=app.workspace.getLeaf('tab');await leaf.openFile(file);app.workspace.setActiveLeaf(leaf,{focus:true});window.__canvasCreationCheck={prior,file,leaf};await new Promise(r=>setTimeout(r,400));const c=leaf.view.canvas,n=c.createTextNode({pos:{x:0,y:0}});window.__canvasCreationCheck.id=n.id;c.zoomToSelection();return JSON.stringify({id:n.id});})()`);
    created=true;
    let state=await waitForEditor();
    assert.equal(state.text,'');
    assert.equal(state.editing,false);
    assert.equal(state.nativeEditor,false);
    console.log('Focused creation opened the empty node in live windowless Emacs, with no Obsidian editor.');
    await closeEditor();
    const background=await evaluate(`(()=>{const s=window.__canvasCreationCheck,c=s.leaf.view.canvas,before=new Set(c.nodes.keys()),rect=c.wrapperEl.getBoundingClientRect(),e=new MouseEvent('dblclick',{bubbles:true,cancelable:true,clientX:rect.left+40,clientY:rect.top+40});c.wrapperEl.dispatchEvent(e);const n=[...c.nodes.values()].find(n=>!before.has(n.id));if(n){s.id=n.id;c.zoomToSelection();}return JSON.stringify({created:!!n});})()`);
    assert.equal(background.created,true,'Background double-click did not create a node');
    state=await waitForEditor();
    assert.equal(state.nativeEditor,false);
    console.log('Background double-click created another node and opened it in windowless Emacs.');
    await closeEditor();
  } finally {
    if(created) await evaluate(`(async()=>{const s=window.__canvasCreationCheck;s.leaf.detach();app.workspace.setActiveLeaf(s.prior,{focus:true});await app.vault.trash(s.file,true);delete window.__canvasCreationCheck;return JSON.stringify(true);})()`);
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
