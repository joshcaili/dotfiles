// Real Chromium layout check. Uses its own temporary profile, no browser window.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocket } = require('ws');
const { bindEditor } = require('../tests/editor-client.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const directoryPromise = fs.mkdtemp('/private/tmp/canvas-emacs-layout-');
let bridge, chrome, client, input, token, errors = '', sequence = 0;
const pending = new Map();
async function until(predicate, message) {
  for (let n=0;n<80;n++) { if(await predicate()) return; await delay(100); }
  throw new Error(message);
}
function command(method, params = {}) {
  return new Promise((resolve,reject)=>{
    const id=++sequence;
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Browser command timed out: '+method));},8000);
    pending.set(id,{resolve,reject,timer}); client.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression) {
  const value=await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(value.exceptionDetails) throw new Error(value.exceptionDetails.text);
  return value.result.value;
}
(async()=>{
  const directory=await directoryPromise;
  const deadline=setTimeout(()=>{bridge?.kill();chrome?.kill();console.error('Browser layout check timed out');process.exit(1);},120000);
  try {
    const image=path.join(directory,'fixture.svg');
    await fs.writeFile(image,'<svg xmlns="http://www.w3.org/2000/svg" width="180" height="80"><rect width="180" height="80" fill="#204080"/><circle cx="90" cy="40" r="25" fill="#ffb040"/></svg>');
    bridge=spawn(process.execPath,[path.join(__dirname,'bridge.cjs')],{stdio:['ignore','pipe','pipe']});
    let output='';bridge.stderr.on('data',data=>{errors=(errors+data).slice(-3000);});
    const info=await new Promise((resolve,reject)=>{
      bridge.stdout.on('data',data=>{output+=data;if(output.includes('\n'))resolve(JSON.parse(output.split('\n')[0]));});
      bridge.once('exit',()=>reject(new Error('Bridge failed: '+errors)));
    });
    token=info.token;const origin=`http://127.0.0.1:${info.port}`;
    const response=await fetch(origin+'/api/session',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({text:'# Large heading\n\nOrdinary body text.\n\n![Fixture](fixture.svg)\n\n![Repeated image](fixture.svg)\n\n![[Wiki fixture.svg|90]]\n\nLast line.\n',baseDirectory:directory,resources:{'Wiki fixture.svg':image}})});
    const session=await response.json();assert.equal(response.status,200,session.error);
    input=new WebSocket(`ws://${new URL(origin).host}/editor?token=${token}`,{origin});
    let state;
    input.on('message',data=>{const value=JSON.parse(data.toString());if(value.op==='render')state=value;});
    await bindEditor(input, session);
    await until(()=>state,'No Emacs state');
    assert.ok(state.runs.some(run=>run.image?.src),'Markdown Modern image object did not reach the browser bridge');
    const profile=path.join(directory,'chrome');
    chrome=spawn(process.env.CANVAS_CHROME_BINARY||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
      '--headless=new','--no-first-run','--no-default-browser-check',`--user-data-dir=${profile}`,'--remote-debugging-port=0','--window-size=900,650','about:blank'
    ],{stdio:['ignore','ignore','ignore']});
    let port;
    await until(async()=>{try{port=Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);return port>0;}catch{return false;}},'Isolated Chrome did not start');
    const targets=await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json());
    client=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
    client.on('message',data=>{const value=JSON.parse(data.toString()),item=pending.get(value.id);if(!item)return;pending.delete(value.id);clearTimeout(item.timer);if(value.error)item.reject(new Error(value.error.message));else item.resolve(value.result);});
    await new Promise((resolve,reject)=>{client.once('open',resolve);client.once('error',reject);});
    await command('Page.enable');
    await command('Emulation.setDeviceMetricsOverride',{width:800,height:600,deviceScaleFactor:2,mobile:false});
    await command('Page.addScriptToEvaluateOnNewDocument',{source:`window.addEventListener('message',event=>{if(event.data?.type==='canvas-emacs-viewer-ready')window.dispatchEvent(new MessageEvent('message',{source:window.parent,data:{type:'canvas-emacs-control',action:'bind',id:${JSON.stringify(session.id)},generation:${session.generation},requestId:'layout-viewer'}}));});`});
    await command('Page.navigate',{url:`${origin}/editor.html#token=${token}`});
    await until(()=>evaluate('!!document.querySelector(".emacs-image")?.complete && document.querySelector(".emacs-image")?.naturalWidth>0'),'The Markdown Modern image did not decode in real Chrome');
    const imageSize=await evaluate('(()=>{const i=document.querySelector(".emacs-image"),r=i.getBoundingClientRect();return {width:r.width,height:r.height,naturalWidth:i.naturalWidth,naturalHeight:i.naturalHeight};})()');
    assert.equal(imageSize.naturalWidth,180);assert.equal(imageSize.naturalHeight,80);
    await until(()=>evaluate('[...document.querySelectorAll(".emacs-image")].filter(i=>i.complete&&i.naturalWidth>0).length===3'),'Repeated and Obsidian wiki image embeds did not load');
    const wikiWidth=await evaluate('document.querySelectorAll(".emacs-image")[2].getBoundingClientRect().width');
    assert.equal(wikiWidth,90,'Obsidian wiki image width was ignored');
    console.log('Relative Markdown image loads and decodes through the authenticated local asset route.');
    await until(()=>evaluate('Number(document.querySelector(".caret")?.dataset.measuredHeight)>0'),'Cursor geometry was not measured');
    async function geometry() {
      return evaluate('(()=>{const c=document.querySelector("#document .caret"),r=c.closest(".buffer-line"),b=c.getBoundingClientRect(),l=r.getBoundingClientRect();return {cursorHeight:b.height,lineHeight:l.height,cursorTop:b.top,lineTop:l.top,fontSize:getComputedStyle(document.body).fontSize};})()');
    }
    const heading=await geometry();
    assert.equal(heading.fontSize,'13px','Font point size was enlarged relative to native macOS Emacs');
    assert.ok(Math.abs(heading.cursorHeight-heading.lineHeight)<=1,JSON.stringify(heading));
    input.send(JSON.stringify({sessionId:session.id,generation:session.generation,op:'point',point:state.lines.find(l=>l.number===3).start}));
    await until(()=>evaluate('document.querySelector(".caret")?.closest(".buffer-line")?.dataset.lineNumber==="3"'),'Cursor did not reach body text');
    const body=await geometry();assert.ok(Math.abs(body.cursorHeight-body.lineHeight)<=1,JSON.stringify(body));
    input.send(JSON.stringify({sessionId:session.id,generation:session.generation,op:'point',point:state.lines.find(l=>l.number===4).start}));
    await until(()=>evaluate('document.querySelector(".caret")?.closest(".buffer-line")?.dataset.lineNumber==="4"'),'Cursor did not reach the blank line');
    const blank=await geometry();assert.ok(Math.abs(blank.cursorHeight-blank.lineHeight)<=1,JSON.stringify(blank));
    input.send(JSON.stringify({sessionId:session.id,generation:session.generation,op:'key',key:'i'}));
    await until(()=>evaluate('document.querySelector("#document .caret")?.dataset.cursorType==="bar"'),'Evil insert beam did not appear');
    const insert=await geometry();assert.ok(Math.abs(insert.cursorHeight-insert.lineHeight)<=1,JSON.stringify(insert));
    input.send(JSON.stringify({sessionId:session.id,generation:session.generation,op:'key',key:'<escape>'}));
    await until(()=>state.evil==='normal','Could not restore Normal mode');
    assert.ok(heading.lineHeight>body.lineHeight,'Variable heading height was lost');
    console.log('Real Chrome geometry matches cursor and highlighted row height for headings, body, blank lines, and insert mode:',JSON.stringify({heading:heading.lineHeight,body:body.lineHeight,blank:blank.lineHeight,insert:insert.lineHeight}));
    const screenshot=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await fs.writeFile('/private/tmp/canvas-emacs-browser-layout.png',Buffer.from(screenshot.data,'base64'));
    console.log('Screenshot: /private/tmp/canvas-emacs-browser-layout.png');
    assert.equal(state.nativeWindows,0);
    await fetch(`${origin}/api/session?id=${session.id}`,{method:'DELETE',headers:{Authorization:`Bearer ${token}`}});
  } finally {
    clearTimeout(deadline);input?.terminate();
    if(client?.readyState===1) await command('Browser.close').catch(()=>{});
    client?.terminate();bridge?.kill();chrome?.kill();
    for(const item of pending.values())clearTimeout(item.timer);
    await Promise.all([bridge,chrome].filter(Boolean).map(process=>new Promise(resolve=>{if(process.exitCode!==null)resolve();else process.once('exit',resolve);}))); 
    await fs.rm(directory,{recursive:true,force:true});
  }
})().catch(error=>{console.error(String(error.message).replaceAll(token||'__no_token__','[redacted]'));process.exitCode=1;});
