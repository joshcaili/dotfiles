const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { bindEditor } = require('./editor-client.cjs');
const cli = process.env.OBSIDIAN_CLI || '/opt/homebrew/bin/obsidian';
async function showCanvas() {
  for (let attempt=0;attempt<80;attempt++) {
    if (!await evaluate('JSON.stringify(document.hidden)')) return;
    if (!attempt) console.log('Waiting for Obsidian to return to the foreground…');
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw new Error('Bring Obsidian to the foreground before running the windowless Canvas check');
}
async function evaluate(code) {
  const { stdout, stderr } = await exec(cli, ['vault=SharedVault', 'eval', `code=${code}`], { timeout: 20000, killSignal: 'SIGKILL' });
  const output = stdout.trim();
  const marker = output.lastIndexOf('=> ');
  const value = (marker >= 0 ? output.slice(marker + 3) : output).trim();
  if (stderr || value.startsWith('Error')) throw new Error(stderr || value);
  try { return JSON.parse(value); }
  catch {
    // CLI can prepend debug output during Canvas detach/re-render.
    await require('node:fs/promises').writeFile('/private/tmp/canvas-emacs-cli-diagnostic.log', stdout, {mode:0o600});
    throw new Error('Obsidian CLI did not return JSON; diagnostic saved in /private/tmp/canvas-emacs-cli-diagnostic.log');
  }
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function zeroNativeWindows(pid) {
  const path = require('node:path');
  const { stdout } = await exec('/usr/bin/swift', [path.join(__dirname,'browser-windows.swift'),String(pid)],{timeout:30000});
  assert.equal(Number(stdout.trim()),0,'The installed windowless editor owns a Quartz window');
}
(async () => {
  let created = false;
  try {
    await showCanvas();
    const ready = await evaluate(`(async()=>{
      const prior=app.workspace.activeLeaf;
      const path='Canvas Emacs Windowless Check '+Date.now()+'.canvas';
      const text=['# Windowless Canvas','','## Heading two','','### Heading three','','#### Heading four','','##### Heading five','','###### Heading six','','Markdown **bold**, *italic*, and \`inline code\`.','','| Item | Count |','| --- | --- |','| Apple | 1 |','| Banana | 2 |','','\`\`\`js','const count = 1;','\`\`\`','','Edit this node in Emacs.'].join(String.fromCharCode(10));
      const file=await app.vault.create(path,JSON.stringify({nodes:[{id:'windowless-check',type:'text',text,x:0,y:0,width:600,height:450},{id:'switch-check',type:'text',text:['# Second node','','| Left | Right |','| --- | --- |','| one | two |','','\`\`\`python','print(42)','\`\`\`'].join(String.fromCharCode(10)),x:650,y:0,width:600,height:450}],edges:[]}));
      const leaf=app.workspace.getLeaf('tab'); await leaf.openFile(file); app.workspace.setActiveLeaf(leaf,{focus:true});
      window.__canvasEmacsCheck={prior,leaf,file};
      return JSON.stringify({path,leaf:leaf.id});
    })()`);
    created = true; console.log('Created disposable Canvas:', ready.path);
    await delay(600);
    const command = await evaluate(`(async()=>{const leaf=window.__canvasEmacsCheck.leaf;app.workspace.setActiveLeaf(leaf,{focus:true});const c=leaf.view.canvas;c.selectOnly(c.nodes.get('windowless-check'));c.zoomToFit();for(let i=0;i<100;i++){if(c.nodes.get('windowless-check').nodeEl?.querySelector('.canvas-node-content')?.isConnected)break;await new Promise(r=>setTimeout(r,50));}return JSON.stringify({active:app.workspace.activeLeaf===leaf,selected:c.selection.size,shown:leaf.view.containerEl.isShown?.(),content:!!c.nodes.get('windowless-check').nodeEl?.querySelector('.canvas-node-content'),invoked:app.commands.executeCommandById('canvas-emacs:canvas-emacs-edit-node')});})()`);
    console.log('Edit command:', JSON.stringify(command));
    let mounted;
    for (let attempt = 0; attempt < 40; attempt++) {
      mounted = await evaluate(`(()=>{const f=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor iframe');return JSON.stringify({mounted:!!f,title:f?.title,status:window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor span')?.textContent,notices:[...document.querySelectorAll('.notice')].map(n=>n.textContent)});})()`);
      if (attempt === 3 && !mounted.mounted) console.log('Startup:', JSON.stringify(mounted));
      if (mounted.mounted) break;
      await delay(500);
    }
    assert.ok(mounted.mounted, 'The windowless editor did not mount in the Canvas node');
    assert.equal(mounted.title, 'Emacs Markdown Modern windowless editor', 'The command did not open the windowless backend');
    console.log('Windowless editor mounted inside the real Canvas node.');
    let displayed;
    for (let attempt = 0; attempt < 30; attempt++) {
      displayed = await evaluate(`(()=>{const el=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor');return JSON.stringify({live:el?.dataset.displayLive,pid:el?.dataset.emacsPid,nativeWindows:Number(el?.dataset.nativeWindows),width:Number(el?.dataset.displayWidth),id:el?.dataset.sessionId,generation:Number(el?.dataset.generation),instance:el?.dataset.viewerInstance,src:el?.querySelector('iframe')?.src});})()`);
      if (displayed.live === 'true') break;
      await delay(400);
    }
    assert.ok(displayed.live === 'true' && displayed.width > 300, 'No live Emacs display in the iframe');
    assert.equal(displayed.nativeWindows, 0, 'The windowless renderer created a graphical frame');
    assert.ok(displayed.pid, 'Missing private Emacs PID');
    await zeroNativeWindows(displayed.pid);
    console.log('Real Canvas iframe displays the windowless Emacs display.');
    await evaluate(`(()=>{const e=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor');window.__canvasEmacsCheck.viewer=e.querySelector('iframe');window.__canvasEmacsCheck.context=e.querySelector('iframe').contentWindow;return JSON.stringify(true);})()`);
    const url = new URL(displayed.src), parameters = new URLSearchParams(url.hash.slice(1));
    const input = new WebSocket(`ws://${url.host}/editor?token=${parameters.get('token')}`, { origin: url.origin });
    let emacsDisplay;
    input.on('message', data => { const value=JSON.parse(data.toString());if(value.op==='render')emacsDisplay=value; });
    await new Promise((resolve,reject)=>{input.once('open',resolve);input.once('error',reject);});
    await bindEditor(input, displayed);
    for(let attempt=0;attempt<40&&!emacsDisplay;attempt++)await delay(50);
    assert.equal(emacsDisplay?.nativeWindows,0);
    assert.equal(emacsDisplay?.mode,'markdown-modern-mode');
    const typography=await evaluate(`(()=>{const p=document.querySelector('.canvas-emacs-typography-probe');return JSON.stringify({body:parseFloat(getComputedStyle(p.querySelector('p')).fontSize),headings:[...p.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(h=>parseFloat(getComputedStyle(h).fontSize))});})()`);
    assert.ok(Math.abs(emacsDisplay.palette.default.size/10-typography.body)<=.1,'Windowless body height diverged from Canvas');
    for(const [index,text] of ['Heading two','Heading three','Heading four','Heading five','Heading six'].entries()){
      const run=emacsDisplay.runs.find(r=>r.text.includes(text));
      assert.ok(run&&Math.abs(run.style.size/10-typography.headings[index+1])<=.1,'Markdown Modern heading size did not match Canvas level '+(index+2));
    }
    console.log('Markdown Modern heading sizes match all Canvas levels, including independently sized headings.');
    input.send(JSON.stringify({sessionId:displayed.id,generation:displayed.generation,op:'key',key:'i'}));
    await delay(250);
    input.send(JSON.stringify({sessionId:displayed.id,generation:displayed.generation,op:'text',text:'OBSIDIAN_WINDOWLESS_CHECK '}));
    let saved;
    for (let attempt = 0; attempt < 30; attempt++) {
      saved = await evaluate(`(async()=>{const s=window.__canvasEmacsCheck;const text=s.leaf.view.canvas.nodes.get('windowless-check').getData().text;const disk=JSON.parse(await app.vault.read(s.file)).nodes[0].text;return JSON.stringify({text,disk});})()`);
      if (saved.text.includes('OBSIDIAN_WINDOWLESS_CHECK') && saved.disk.includes('OBSIDIAN_WINDOWLESS_CHECK')) break;
      await delay(400);
    }
    if (!saved.text.includes('OBSIDIAN_WINDOWLESS_CHECK') || !saved.disk.includes('OBSIDIAN_WINDOWLESS_CHECK')) console.log('Save diagnostic:',JSON.stringify(saved));
    assert.ok(saved.text.includes('OBSIDIAN_WINDOWLESS_CHECK') && saved.disk.includes('OBSIDIAN_WINDOWLESS_CHECK'), 'Saved Emacs text did not reach the node and .canvas file');
    input.close();

    console.log('Typed text autosaved through the real node API to the .canvas file.');
    const second=await evaluate(`(async()=>{const s=window.__canvasEmacsCheck,n=s.leaf.view.canvas.nodes.get('switch-check'),started=performance.now();n.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));for(let i=0;i<800;i++){const e=n.nodeEl.querySelector('.canvas-emacs-editor'),firstOpen=!!s.leaf.view.canvas.nodes.get('windowless-check').nodeEl.querySelector('.canvas-emacs-editor');if(e?.dataset.displayLive==='true'&&!firstOpen)return JSON.stringify({live:e.dataset.displayLive,pid:e.dataset.emacsPid,nativeWindows:Number(e.dataset.nativeWindows),reused:e.dataset.displayReused,id:e.dataset.sessionId,generation:Number(e.dataset.generation),instance:e.dataset.viewerInstance,src:e.querySelector('iframe').src,firstOpen,switchMs:Math.round(performance.now()-started),phases:{save:Number(e.dataset.switchSaveMs),open:Number(e.dataset.switchOpenMs),buffer:Number(e.dataset.switchBufferMs),render:Number(e.dataset.switchRenderMs)}});await new Promise(r=>setTimeout(r,10));}throw new Error('Switch did not display: '+JSON.stringify({notices:[...document.querySelectorAll('.notice')].map(e=>e.textContent),editors:[...s.leaf.view.containerEl.querySelectorAll('.canvas-emacs-editor')].map(e=>({status:e.querySelector('span')?.textContent,live:e.dataset.displayLive,timing:e.dataset}))}));})()`);
    console.log('Full Canvas double-click to live display:',second.switchMs+' ms',JSON.stringify(second.phases));
    assert.equal(second.reused, 'true', 'Windowless Emacs was restarted during switching');
    assert.equal(second.instance, displayed.instance, 'The iframe browsing context was reloaded while switching');
    assert.equal(second.nativeWindows, 0, 'A graphical Emacs frame was created during switching');
    assert.equal(second.pid, displayed.pid, 'The Canvas switch restarted terminal Emacs');
    assert.ok(second.live==='true' && !second.firstOpen,'The editor did not move to the second node');
    const secondUrl=new URL(second.src),secondParams=new URLSearchParams(secondUrl.hash.slice(1));
    const secondInput=new WebSocket(`ws://${secondUrl.host}/editor?token=${secondParams.get('token')}`,{origin:secondUrl.origin});
    await new Promise((resolve,reject)=>{secondInput.once('open',resolve);secondInput.once('error',reject);});
    await bindEditor(secondInput, second);
    secondInput.send(JSON.stringify({sessionId:second.id,generation:second.generation,op:'text',text:'SWITCH_FLUSH_CHECK '}));
    await delay(100);
    await evaluate(`(()=>{const n=window.__canvasEmacsCheck.leaf.view.canvas.nodes.get('windowless-check');n.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));return JSON.stringify(true);})()`);
    let switchedBack;
    for(let attempt=0;attempt<40;attempt++) {
      switchedBack=await evaluate(`(async()=>{const s=window.__canvasEmacsCheck,e=s.leaf.view.canvas.nodes.get('windowless-check').nodeEl.querySelector('.canvas-emacs-editor'),disk=JSON.parse(await app.vault.read(s.file));return JSON.stringify({live:e?.dataset.displayLive,text:s.leaf.view.canvas.nodes.get('switch-check').getData().text,disk:disk.nodes.find(n=>n.id==='switch-check').text});})()`);
      if(switchedBack.live==='true' && switchedBack.disk.includes('SWITCH_FLUSH_CHECK')) break;
      await delay(300);
    }
    secondInput.close();
    assert.ok(switchedBack.live==='true' && switchedBack.text.includes('SWITCH_FLUSH_CHECK') && switchedBack.disk.includes('SWITCH_FLUSH_CHECK'),'Switching did not flush the last keystrokes before autosave');
    console.log('Double-click switched nodes and flushed the final input before the autosave delay.');
    await evaluate(`(()=>{const e=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor'),f=e.querySelector('iframe');window.dispatchEvent(new MessageEvent('message',{source:f.contentWindow,origin:new URL(f.src).origin,data:{type:'canvas-emacs-close',id:e.dataset.sessionId,generation:Number(e.dataset.generation)}}));return JSON.stringify(true);})()`);
    for (let attempt = 0; attempt < 30; attempt++) {
      const closed = await evaluate(`JSON.stringify(!window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor'))`);
      if (closed) { console.log('Save & close restored the regular Canvas node.'); break; }
      await delay(400);
      if (attempt === 29) throw new Error('Save & close did not dismiss the editor');
    }
    await delay(5500);
    // Obsidian suspends Canvas virtualization when another app comes forward.
    await showCanvas();
    await delay(500);
    const doubleClick = await evaluate(`(async()=>{const leaf=window.__canvasEmacsCheck.leaf;app.workspace.setActiveLeaf(leaf,{focus:true});const c=leaf.view.canvas,n=c.nodes.get('windowless-check');c.selectOnly(n);c.zoomToFit();await new Promise(r=>setTimeout(r,500));const content=n.nodeEl.querySelector('.canvas-node-content');const info={connected:content.isConnected,hidden:document.hidden,shown:leaf.view.containerEl.isShown?.()};content.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));return JSON.stringify(info);})()`);
    assert.ok(doubleClick.connected && !doubleClick.hidden, 'Canvas did not render a connected node for double-click: '+JSON.stringify(doubleClick));
    let reopened;
    for (let attempt=0;attempt<40;attempt++) {
      reopened=await evaluate(`(()=>{const el=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor');return JSON.stringify({live:el?.dataset.displayLive,title:el?.querySelector('iframe')?.title,width:Number(el?.dataset.displayWidth),height:Number(el?.dataset.displayHeight),id:el?.dataset.sessionId,generation:Number(el?.dataset.generation),instance:el?.dataset.viewerInstance,src:el?.querySelector('iframe')?.src,notices:[...document.querySelectorAll('.notice')].map(n=>n.textContent)});})()`);
      if (attempt === 3 && reopened.live !== 'true') console.log('Reopening:', JSON.stringify({notices:reopened.notices}));
      if(reopened.live==='true') break;
      await delay(300);
    }
    assert.equal(reopened.live,'true','Double-click did not open the windowless editor');
    assert.equal(reopened.title, 'Emacs Markdown Modern windowless editor', 'Double-click did not open the windowless backend');
    assert.equal(reopened.instance, displayed.instance, 'Closing/reopening reloaded the windowless viewer');
    await evaluate(`(()=>{const s=window.__canvasEmacsCheck,f=s.leaf.view.containerEl.querySelector('.canvas-emacs-editor iframe');return JSON.stringify(f===s.viewer&&f.contentWindow===s.context);})()`).then(same=>assert.equal(same,true,'Iframe identity was lost'));
    await delay(700);
    const beforeResize=await evaluate(`(()=>{const e=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor');return JSON.stringify({width:Number(e.dataset.displayWidth),height:Number(e.dataset.displayHeight)});})()`);
    await evaluate(`(()=>{const c=window.__canvasEmacsCheck.leaf.view.canvas,n=c.nodes.get('windowless-check');n.setData({...n.getData(),width:780,height:570});c.requestSave();return JSON.stringify(true);})()`);
    let resized;
    for(let attempt=0;attempt<30;attempt++) {
      resized=await evaluate(`(()=>{const e=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor');return JSON.stringify({width:Number(e.dataset.displayWidth),height:Number(e.dataset.displayHeight)});})()`);
      if(resized.width>beforeResize.width && resized.height>beforeResize.height) break;
      await delay(300);
    }
    assert.ok(resized.width>beforeResize.width && resized.height>beforeResize.height,'The embedded frame did not follow Canvas node resizing');
    console.log('Double-click opening and actual Canvas node resizing passed.');
    const nextUrl=new URL(reopened.src),nextParameters=new URLSearchParams(nextUrl.hash.slice(1));
    const nextInput=new WebSocket(`ws://${nextUrl.host}/editor?token=${nextParameters.get('token')}`,{origin:nextUrl.origin});
    await new Promise((resolve,reject)=>{nextInput.once('open',resolve);nextInput.once('error',reject);});
    await bindEditor(nextInput, reopened);
    nextInput.send(JSON.stringify({sessionId:reopened.id,generation:reopened.generation,op:'text',text:'UNSAVED_WINDOWLESS_CHECK '}));
    await delay(500);
    await evaluate(`(()=>{const e=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor'),f=e.querySelector('iframe');window.dispatchEvent(new MessageEvent('message',{source:f.contentWindow,origin:new URL(f.src).origin,data:{type:'canvas-emacs-close',id:e.dataset.sessionId,generation:Number(e.dataset.generation)}}));return JSON.stringify(true);})()`);
    let discarded;
    for(let attempt=0;attempt<30;attempt++) {
      discarded=await evaluate(`(()=>{const s=window.__canvasEmacsCheck;return JSON.stringify({closed:!s.leaf.view.containerEl.querySelector('.canvas-emacs-editor'),text:s.leaf.view.canvas.nodes.get('windowless-check').getData().text});})()`);
      if(discarded.closed) break;
      await delay(300);
    }
    nextInput.close();
    assert.ok(discarded.closed && discarded.text.includes('UNSAVED_WINDOWLESS_CHECK') && discarded.text.includes('OBSIDIAN_WINDOWLESS_CHECK'),'Close did not flush the latest text');
    console.log('Close saved the latest text before restoring the node.');
    const measured=await evaluate(`(async()=>{
      const s=window.__canvasEmacsCheck,c=s.leaf.view.canvas;
      const times=[],phases=[];
      for(let index=0;index<20;index++){
        const n=c.nodes.get(index%2?'switch-check':'windowless-check');
        const started=performance.now();
        n.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
        let e;
        for(let attempt=0;attempt<1500;attempt++){
          e=n.nodeEl.querySelector('.canvas-emacs-editor');
          if(e?.dataset.displayLive==='true'&&e.dataset.parked==='false')break;
          await new Promise(r=>setTimeout(r,5));
        }
        if(e?.dataset.displayLive!=='true')throw new Error('Warm frame timed out');
        if(e.querySelector('iframe')!==s.viewer||e.querySelector('iframe').contentWindow!==s.context)throw new Error('Persistent iframe changed');
        times.push(Math.round(performance.now()-started));
        phases.push({save:Number(e.dataset.switchSaveMs),open:Number(e.dataset.switchOpenMs),buffer:Number(e.dataset.switchBufferMs),render:Number(e.dataset.switchRenderMs)});
      }
      const sorted=[...times].sort((a,b)=>a-b);
      return JSON.stringify({warmOpenMs:times,medianMs:sorted[10],p95Ms:sorted[18],phases});
    })()`);
    await require('node:fs/promises').writeFile('/private/tmp/canvas-emacs-windowless-obsidian-benchmark.json',JSON.stringify(measured,null,2));
    await zeroNativeWindows(displayed.pid);
    console.log('Actual windowless Canvas warm timing:',JSON.stringify({warmOpenMs:measured.warmOpenMs,medianMs:measured.medianMs,p95Ms:measured.p95Ms}));
    const virtualized=await evaluate(`(async()=>{
      const s=window.__canvasEmacsCheck,c=s.leaf.view.canvas,n=c.nodes.get('switch-check');
      c.panTo(100000,100000);
      for(let i=0;i<200;i++){if(!n.nodeEl.querySelector('.canvas-emacs-editor'))break;await new Promise(r=>setTimeout(r,10));}
      const parked=s.viewer.closest('.canvas-emacs-parking');
      const same=!!parked&&s.viewer.isConnected&&s.viewer.contentWindow===s.context;
      c.zoomToFit();
      for(let i=0;i<200;i++){if(n.nodeEl.querySelector('.canvas-node-content')?.isConnected)break;await new Promise(r=>setTimeout(r,10));}
      await new Promise(r=>setTimeout(r,350));
      n.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
      for(let i=0;i<800;i++){if(n.nodeEl.querySelector('.canvas-emacs-editor')?.dataset.displayLive==='true')break;await new Promise(r=>setTimeout(r,10));}
      return JSON.stringify({same,reopened:n.nodeEl.querySelector('.canvas-emacs-editor')?.dataset.displayLive==='true',context:s.viewer.contentWindow===s.context});
    })()`);
    assert.deepEqual(virtualized,{same:true,reopened:true,context:true},'Canvas virtualization destroyed the persistent viewer');
    console.log('Canvas viewport virtualization parked the iframe and reopened the same context.');
    const conflictBinding=await evaluate(`(()=>{const s=window.__canvasEmacsCheck,n=s.leaf.view.canvas.nodes.get('switch-check'),e=n.nodeEl.querySelector('.canvas-emacs-editor');return JSON.stringify({src:e.querySelector('iframe').src,id:e.dataset.sessionId,generation:Number(e.dataset.generation)});})()`);
    await evaluate(`(()=>{const s=window.__canvasEmacsCheck,n=s.leaf.view.canvas.nodes.get('switch-check');n.setData({...n.getData(),text:n.getData().text+'\\nOUTSIDE_EDIT_CHECK'});s.leaf.view.canvas.requestSave();return JSON.stringify(true);})()`);
    const conflictURL=new URL(conflictBinding.src),conflictParams=new URLSearchParams(conflictURL.hash.slice(1));
    const conflictInput=new WebSocket(`ws://${conflictURL.host}/editor?token=${conflictParams.get('token')}`,{origin:conflictURL.origin});
    await new Promise((resolve,reject)=>{conflictInput.once('open',resolve);conflictInput.once('error',reject);});
    await bindEditor(conflictInput, conflictBinding);
    conflictInput.send(JSON.stringify({sessionId:conflictBinding.id,generation:conflictBinding.generation,op:'text',text:'CONFLICT_DRAFT_CHECK '}));
    let blocked;
    for(let attempt=0;attempt<40;attempt++){
      blocked=await evaluate(`(()=>{const s=window.__canvasEmacsCheck,n=s.leaf.view.canvas.nodes.get('switch-check');return JSON.stringify({status:[...document.querySelectorAll('.notice')].map(e=>e.textContent).join(' '),text:n.getData().text});})()`);
      if(/outside|changed|conflict/i.test(blocked.status||''))break;
      await delay(150);
    }
    assert.match(blocked.status,/outside|changed|conflict/i);
    await evaluate(`(()=>{const n=window.__canvasEmacsCheck.leaf.view.canvas.nodes.get('windowless-check');n.nodeEl.querySelector('.canvas-node-content').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));return JSON.stringify(true);})()`);
    await delay(200);
    const retainedConflict=await evaluate(`(()=>{const s=window.__canvasEmacsCheck,n=s.leaf.view.canvas.nodes.get('switch-check'),e=n.nodeEl.querySelector('.canvas-emacs-editor');return JSON.stringify({id:e?.dataset.sessionId,text:n.getData().text});})()`);
    assert.equal(retainedConflict.id,conflictBinding.id,'Conflict allowed switching to a destination buffer');
    assert.ok(retainedConflict.text.includes('OUTSIDE_EDIT_CHECK')&&!retainedConflict.text.includes('CONFLICT_DRAFT_CHECK'),'Conflict overwrote outside text');
    conflictInput.close();
    await evaluate(`(()=>{const e=window.__canvasEmacsCheck.leaf.view.containerEl.querySelector('.canvas-emacs-editor'),f=e.querySelector('iframe');window.dispatchEvent(new MessageEvent('message',{source:f.contentWindow,origin:new URL(f.src).origin,data:{type:'canvas-emacs-close',id:e.dataset.sessionId,generation:Number(e.dataset.generation)}}));return JSON.stringify(true);})()`);
    await delay(500);
    console.log('Outside edit blocked switching, preserved node text, and released the recoverable draft.');
    await zeroNativeWindows(displayed.pid);
    console.log('Installed windowless Emacs owns zero Quartz windows throughout editing and Close.');
  } finally {
    if (created) await evaluate(`(async()=>{const s=window.__canvasEmacsCheck,path=s.file.path;s.leaf.detach();app.workspace.setActiveLeaf(s.prior,{focus:true});await new Promise(r=>setTimeout(r,1000));for(let i=0;i<3;i++){const f=app.vault.getAbstractFileByPath(path);if(!f)break;await app.vault.trash(f,true);await new Promise(r=>setTimeout(r,500));}delete window.__canvasEmacsCheck;if(app.vault.getAbstractFileByPath(path))throw Error('Disposable Canvas cleanup failed');return JSON.stringify(true);})()`);
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
