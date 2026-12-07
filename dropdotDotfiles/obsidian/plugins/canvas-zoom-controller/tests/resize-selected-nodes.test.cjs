const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers/plugin.cjs');

async function resizeHarness(t) {
  const harness = await setup();
  t.after(() => harness.stop());
  const view = harness.makeView();
  const { canvas } = view;
  const events = [];
  Object.assign(canvas, {
    config: { minContainerDimension: 80 },
    nodes: new Map(),
    selection: new Set(),
    requestPushHistory: { run: () => events.push('flush') },
    requestSave: () => events.push('save')
  });
  harness.activate(view);

  function addCard(id, data) {
    let state = { id, type: 'text', x: 47, y: 83, width: 269, height: 200, ...data };
    const nodeEl = view.containerEl.appendChild(harness.window.document.createElement('div'));
    nodeEl.className = 'canvas-node';
    const node = {
      id, nodeEl,
      getData: () => state,
      setData(next) { state = next; events.push(id); }
    };
    canvas.nodes.set(id, node);
    return node;
  }

  function addContent(parent, className, height, {
    viewportHeight = 0, scrollHeight = viewportHeight, proposedContentHeight = height
  } = {}) {
    const content = parent.appendChild(parent.ownerDocument.createElement('div'));
    content.className = className;
    const card = parent.closest('.canvas-node') ?? parent.ownerDocument.defaultView.frameElement.closest('.canvas-node');
    const proposedHeight = () => {
      const height = Number.parseFloat(card.style.getPropertyValue('--canvas-node-height'));
      return height !== card.offsetHeight ? height : NaN;
    };
    Object.defineProperty(content, 'clientHeight', { get() {
      const nextHeight = proposedHeight();
      return Number.isFinite(nextHeight) ? nextHeight - Math.max(0, card.offsetHeight - viewportHeight) : viewportHeight;
    } });
    Object.defineProperty(content, 'scrollHeight', { get() {
      if (content.style.height === 'min-content') {
        events.push('measure');
        return height;
      }
      return Number.isFinite(proposedHeight()) ? Math.max(content.clientHeight, proposedContentHeight) : scrollHeight;
    } });
    return content;
  }

  return { ...harness, view, canvas, events, addCard, addContent,
    command: harness.commands.get('resize-nodes-to-fit-content') };
}

test('fits rendered text and Markdown cards once and saves a mixed selection as one operation', async t => {
  const { canvas, events, addCard, addContent, command, notices } = await resizeHarness(t);
  const text = addCard('text', { text: '[[Content]]', color: '3', dynamicHeight: false });
  const note = addCard('note', { type: 'file', file: 'Notes/Content.md', subpath: '#Heading' });
  const shortText = addCard('short', {});
  const group = addCard('group', { type: 'group' });
  const link = addCard('link', { type: 'link' });
  const image = addCard('image', { type: 'file', file: 'Image.png' });
  const unselected = addCard('unselected', {});
  Object.defineProperty(text.nodeEl, 'offsetHeight', { value: 200 });
  text.nodeEl.style.height = '200px';
  text.nodeEl.style.setProperty('--canvas-node-height', '200px');
  const preview = addContent(text.nodeEl, 'markdown-preview-view markdown-rendered', 271,
    { viewportHeight: 172, scrollHeight: 282, proposedContentHeight: 300 });
  preview.style.setProperty('height', '100%', 'important');
  Object.defineProperty(note.nodeEl, 'offsetHeight', { value: 200 });
  addContent(note.nodeEl, 'markdown-preview-view markdown-rendered', 121, { viewportHeight: 172 });
  addContent(shortText.nodeEl, 'markdown-preview-view markdown-rendered', 21);
  const beforeText = text.getData();
  const beforeNote = note.getData();
  const selected = new Set([text, note, shortText, group, link, image, { id: 'edge' }, { id: unselected.id }]);
  canvas.selection = selected;

  assert.equal(command.checkCallback(true), true);
  assert.deepEqual(events, []);
  assert.equal(preview.style.height, '100%');
  assert.equal(command.checkCallback(false), true);
  assert.deepEqual({ ...text.getData() }, { ...beforeText, height: 340 });
  assert.deepEqual({ ...note.getData() }, { ...beforeNote, height: 161 });
  assert.equal(shortText.getData().height, 80);
  assert.equal(preview.style.height, '100%');
  assert.equal(preview.style.getPropertyPriority('height'), 'important');
  assert.equal(text.nodeEl.style.height, '200px');
  assert.equal(text.nodeEl.style.getPropertyValue('--canvas-node-height'), '200px');
  for (const skipped of [group, link, image, unselected]) assert.equal(skipped.getData().height, 200);
  assert.equal(canvas.selection, selected);
  assert.deepEqual(events, ['measure', 'measure', 'measure', 'flush', 'text', 'note', 'short', 'save', 'flush']);
  assert.deepEqual(notices, []);

  events.length = 0;
  assert.equal(command.checkCallback(false), true);
  assert.deepEqual(events, ['measure', 'measure', 'measure']);
});

test('uses the active editor inside its iframe and reports cards that cannot be measured', async t => {
  const { canvas, events, addCard, addContent, command, notices } = await resizeHarness(t);
  const editing = addCard('editing', {});
  const iframe = editing.nodeEl.appendChild(editing.nodeEl.ownerDocument.createElement('iframe'));
  const editor = iframe.contentDocument.body;
  editing.isEditing = true;
  editing.child = { editMode: { cm: { dom: editor } } };
  Object.defineProperty(editing.nodeEl, 'offsetHeight', { value: 200 });
  const scroller = addContent(editor, 'cm-scroller', 463, { viewportHeight: 178, scrollHeight: 455 });
  addContent(editing.nodeEl, 'markdown-preview-view markdown-rendered', 57);
  const hidden = addCard('hidden', {});
  addContent(hidden.nodeEl, 'markdown-preview-view markdown-rendered', 0);
  const detached = addCard('detached', {});
  addContent(detached.nodeEl, 'markdown-preview-view markdown-rendered', 125);
  detached.nodeEl.remove();

  canvas.selection = new Set([editing, hidden, detached]);
  assert.equal(command.checkCallback(false), true);
  assert.equal(editing.getData().height, 497);
  assert.equal(scroller.style.height, '');
  assert.equal(hidden.getData().height, 200);
  assert.equal(detached.getData().height, 200);
  assert.deepEqual(events, ['measure', 'measure', 'flush', 'editing', 'save', 'flush']);
  assert.match(notices[0], /^2 selected cards/);

  canvas.selection = new Set([hidden]);
  events.length = 0;
  assert.equal(command.checkCallback(false), true);
  assert.deepEqual(events, ['measure']);
  assert.match(notices[1], /^A selected card/);
});

test('disables the command in read-only Canvas views and without a live eligible selection', async t => {
  const { canvas, events, addCard, command, activate } = await resizeHarness(t);
  const text = addCard('text', {});
  const group = addCard('group', { type: 'group' });
  for (const selection of [[], [group], [{ id: text.id }]]) {
    canvas.selection = new Set(selection);
    assert.equal(command.checkCallback(true), false);
    assert.equal(command.checkCallback(false), false);
  }
  canvas.selection = new Set([text]);
  canvas.readonly = true;
  assert.equal(command.checkCallback(true), false);
  assert.equal(command.checkCallback(false), false);
  canvas.readonly = false;
  activate({ getViewType: () => 'markdown', canvas });
  assert.equal(command.checkCallback(true), false);
  assert.equal(command.checkCallback(false), false);
  assert.deepEqual(events, []);
});
