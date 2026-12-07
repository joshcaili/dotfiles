const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function withBrowser(run) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'native-vim-surround-browser-'));
    const executable = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const child = spawn(executable, ['--headless', '--disable-gpu', '--no-sandbox', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
    let socket, nextId = 0;
    const pending = new Map();
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const deadline = setTimeout(() => child.kill(), 180000);
    try {
        for (let i = 0; i < 150 && !fs.existsSync(path.join(profile, 'DevToolsActivePort')); i++) await wait(100);
        const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
        const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
        socket.onmessage = event => {
            const message = JSON.parse(event.data), request = pending.get(message.id);
            if (!request) return;
            pending.delete(message.id);
            message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
        };
        socket.onclose = () => { for (const request of pending.values()) request.reject(new Error('Browser closed')); pending.clear(); };
        const send = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
        });
        const evaluate = async expression => {
            const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result.value;
        };
        return await run({ send, evaluate, wait });
    } finally {
        clearTimeout(deadline);
        if (socket?.readyState === 1) socket.send(JSON.stringify({ id: ++nextId, method: 'Browser.close' }));
        socket?.close(); child.kill();
        await Promise.race([new Promise(resolve => child.once('exit', resolve)), wait(500)]);
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
}
module.exports = { withBrowser };
