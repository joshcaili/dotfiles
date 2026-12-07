// Real isolated Emacs check for source and display beyond the former 80k cap.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocket } = require('ws');
const { bindEditor } = require('../tests/editor-client.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, socket, token, latest, errors = '';
const directoryPromise = fs.mkdtemp('/private/tmp/canvas-emacs-long-document-');
async function until(predicate, message) {
  for (let n = 0; n < 100; n++) { if (await predicate()) return; await delay(100); }
  if (latest) console.error(JSON.stringify({ heading: latest.runs.filter(run => run.text.includes('DISTANT-HEADING')).map(run => ({ kind: run.overlayKind, style: run.style })), point: latest.point }));
  throw new Error(message);
}
async function main() {
  const directory = await directoryPromise;
  const image = path.join(directory, 'fixture.svg');
  await fs.writeFile(image, '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="80"><rect width="180" height="80" fill="#204080"/></svg>');
  child = spawn(process.execPath, [path.join(__dirname, 'bridge.cjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', data => { errors = (errors + data).slice(-3000); });
  const info = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', data => { output += data; if (output.includes('\n')) resolve(JSON.parse(output.split('\n')[0])); });
    child.once('exit', code => reject(new Error(`Long-document bridge exited (${code}): ${errors}`)));
  });
  token = info.token;
  const origin = `http://127.0.0.1:${info.port}`;
  const api = async (method, suffix, body) => {
    const response = await fetch(`${origin}/api/${suffix}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json(); assert.equal(response.status, 200, value.error); return value;
  };
  const text = ('Ordinary body paragraph, with Unicode 🌱 and ' + 'words '.repeat(16) + '\n\n').repeat(700) + '\n' +
    '## DISTANT-HEADING\n\n| Item | Count |\n| --- | --- |\n| Apple | 1 |\n\n' +
    '```javascript\nconst value = 42;\n```\n\n![Standard](fixture.svg)\n\n' +
    'Leading words before a ![[Wiki fixture.svg|75]] image in a paragraph.\n\nLAST-SOURCE-LINE\n';
  const position = needle => [...text.slice(0, text.indexOf(needle))].length + 1;
  const session = await api('POST', 'session', { text, baseDirectory: directory, resources: { 'Wiki fixture.svg': image },
    typography: { bodyPx: 18, headingPx: [36, 30, 24, 22, 20, 18] } });
  console.log('Opened the disposable long document.');
  socket = new WebSocket(`ws://127.0.0.1:${info.port}/editor?token=${token}`, { origin });
  socket.on('message', data => { const value = JSON.parse(data.toString()); if (value.op === 'render') latest = value; else if (value.error) console.error(value.error); });
  await bindEditor(socket, session);
  await until(() => latest, 'No long-document browser state');
  console.log('Received the complete long-document snapshot.');
  assert.equal(latest.nativeWindows, 0);
  assert.ok(latest.runs.some(run => run.start > 80000 && run.text.includes('LAST-SOURCE-LINE')), 'Source after 80k was truncated');
  assert.equal(latest.palette.default.size, 180, 'Canvas body height did not reach Emacs faces');
  const heading = position('## DISTANT'), paragraph = position('Leading words');
  socket.send(JSON.stringify({ sessionId: session.id, generation: session.generation, op: 'viewport', start: heading, end: paragraph - 1 }));
  await until(() => latest.runs.some(run => run.text.includes('DISTANT-HEADING') && run.style?.size === 300), 'A distant heading did not JIT-render at the Canvas heading height');
  console.log('Rendered distant Markdown blocks.');
  assert.ok(latest.runs.some(run => run.start > heading && run.overlayKind === 'table' && /[│┌┬└┘]/.test(run.text)), 'A distant table did not render');
  assert.ok(latest.runs.some(run => run.start > heading && /code/.test(run.overlayKind || '')), 'A distant fenced block did not render');
  assert.ok(latest.runs.some(run => run.start > heading && run.image?.src), 'A distant standard Markdown image did not render');
  // Request only the beginning of a paragraph. Markdown Modern expands JIT to
  // its whole block, and Wiki images must use those returned block boundaries.
  socket.send(JSON.stringify({ sessionId: session.id, generation: session.generation, op: 'viewport', start: paragraph, end: paragraph + 5 }));
  await until(() => latest.runs.some(run => run.start > paragraph + 5 && run.image?.width === 75), 'Wiki image beyond the requested range was lost during block expansion');
  console.log('Rendered a Wiki image beyond the requested viewport bounds.');
  socket.send(JSON.stringify({ sessionId: session.id, generation: session.generation, op: 'point', point: position('LAST-SOURCE-LINE') }));
  await until(() => latest.point === position('LAST-SOURCE-LINE'), 'Point could not reach the end of a long document');
  assert.equal(latest.nativeWindows, 0);
  await api('DELETE', `session?id=${session.id}`);
  console.log('Long source exports past 80k; distant headings, tables, fences, standard images, and Wiki block expansion render with Canvas heights and zero graphical frames.');
}
const deadline = setTimeout(() => { socket?.terminate(); child?.kill(); console.error('Long-document verification timed out'); process.exit(1); }, 120000);
main().catch(error => { console.error(String(error.message).replaceAll(token || '__no_token__', '[redacted]')); process.exitCode = 1; })
  .finally(async () => {
    clearTimeout(deadline); socket?.terminate();
    if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
    await fs.rm(await directoryPromise, { recursive: true, force: true });
  });
