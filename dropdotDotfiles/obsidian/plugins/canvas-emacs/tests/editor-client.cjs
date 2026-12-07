function bindEditor(socket, session) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('Editor bind timed out')), 10000);
    const done = error => {
      clearTimeout(timer); socket.off('message', message); socket.off('error', failed); socket.off('close', closed);
      error ? reject(error) : resolve();
    };
    const failed = error => done(error), closed = () => done(new Error('Editor closed before binding'));
    const message = data => {
      const value = JSON.parse(data.toString());
      if (value.op === 'bound' && value.requestId === 'test-bind') done(value.error ? new Error(value.error) : null);
    };
    socket.on('message', message); socket.once('error', failed); socket.once('close', closed);
    const send = () => socket.send(JSON.stringify({ op: 'bind', sessionId: session.id, generation: session.generation, requestId: 'test-bind' }));
    if (socket.readyState === 1) send(); else socket.once('open', send);
  });
}
function bindViewer(window, session) {
  const send = () => window.dispatchEvent(new window.MessageEvent('message', { source: window.parent,
    data: { type: 'canvas-emacs-control', action: 'bind', id: session.id, generation: session.generation, requestId: 'test-viewer' } }));
  window.addEventListener('message', event => { if (event.data?.type === 'canvas-emacs-viewer-ready') send(); });
}
module.exports = { bindEditor, bindViewer };
