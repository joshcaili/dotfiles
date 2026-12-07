const test = require('node:test');
const assert = require('node:assert/strict');
const {
  analyzeGallerySearchCompletionContext: contextAt,
  gallerySearchCompletionCatalog: buildCatalog,
  gallerySearchCompletionDescriptors: suggestions,
  applyGallerySearchCompletion: apply
} = require('../src/ui/search/gallery-search-completions.js');
const { parseQueryLanguage } = require('../src/domain/services/query-language.js');

const catalog = buildCatalog([
  { entityType: 'tag', rawId: 'plastic', name: 'plastic', labels: ['Tag'] },
  { entityType: 'graph', rawId: 'person', name: 'Plastic Expert', labels: ['Person'], properties: { name: 'Plastic Expert', age: 42 } },
  { entityType: 'graph', rawId: 'punctuation', name: 'plastic "type"', labels: ['Person-Author'], properties: { name: 'plastic "type"' } }
]);
const query = ':Entry{} -"()"*-> {} <-hasInstance- {} <-"parentof"*- {name:plastic}';

test('the exact path offers global names at every position inside the final value', () => {
  const start = query.indexOf('plastic');
  for (const cursor of [start, start + 3, query.length - 1]) {
    const context = contextAt(query, cursor);
    assert.equal(context.kind, 'value');
    assert.equal(context.label, null);
    assert.equal(context.property, 'name');
    assert.equal(context.from, start);
    assert.equal(context.to, query.length - 1);
    assert(suggestions(catalog, context).some(item => item.label === 'plastic'));
  }
  assert.equal(contextAt(query, query.length), null);
});

test('relationship directions, quoting and repetition do not become node labels', () => {
  for (const relationship of ['->', '<-', '--', '-parentof->', '<-parentof-', '-parentof-', '-parentof*->', '<-parentof*-', '-"()"*->', '<-"parentof"*-', "<-'parentof'*-", '-"pa\\"rent"*->']) {
    for (const gap of ['', ' ']) {
      const source = `:Entry{} ${relationship}${gap}{name:pla}`;
      const context = contextAt(source, source.length - 1);
      assert.equal(context.label, null, source);
      assert(suggestions(catalog, context).some(item => item.label === 'plastic'), source);
      const propertySource = `:Entry{} ${relationship}${gap}{na}`;
      const propertyContext = contextAt(propertySource, propertySource.length - 1);
      assert.equal(propertyContext.kind, 'property');
      assert.equal(propertyContext.label, null);
      assert(suggestions(catalog, propertyContext).some(item => item.label === 'name:'));
    }
  }
});

test('real labels retain scoping, including adjacent arrows and quoted punctuation', () => {
  for (const label of [':Person', 'Person', ':"Person"', ':"Person-Author"']) {
    const source = `:Entry{} ->${label}{name:pla}`;
    const context = contextAt(source, source.length - 1);
    assert.equal(context.label, label.includes('Author') ? 'Person-Author' : 'Person');
    const rows = suggestions(catalog, context);
    assert(rows.length > 0);
    assert(!rows.some(item => item.detail === 'Tag'));
  }
});

test('selection replaces only the current value and preserves the path and closing brace', () => {
  const context = contextAt(query, query.indexOf('plastic') + 3);
  const selected = suggestions(catalog, context).find(item => item.label === 'Plastic Expert');
  const edit = apply(query, context, selected);
  assert.equal(edit.text, query.replace('name:plastic', 'name:"Plastic Expert"'));
  assert.equal(edit.cursor, edit.text.length - 1);
  assert.doesNotThrow(() => parseQueryLanguage(edit.text));
  const quoted = query.replace('name:plastic', 'name:"pla"');
  const quotedContext = contextAt(quoted, quoted.indexOf('pla') + 3);
  const quotedEdit = apply(quoted, quotedContext, suggestions(catalog, quotedContext).find(item => item.label === 'plastic "type"'));
  assert.equal(quotedEdit.text, query.replace('name:plastic', 'name:"plastic \\"type\\""'));
  assert.doesNotThrow(() => parseQueryLanguage(quotedEdit.text));
});
