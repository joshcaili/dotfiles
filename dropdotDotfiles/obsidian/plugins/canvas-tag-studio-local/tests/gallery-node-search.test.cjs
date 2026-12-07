const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/load-source.cjs');
const { parseGalleryNodeSearch: parse, matchesGalleryNodeSearch: matches } = require('../src/domain/services/gallery/gallery-node-search.js');
const { analyzeGallerySearchCompletionContext: completion } = require('../src/ui/search/gallery-search-completions.js');
const { isGallerySearchMatch } = require('../src/domain/services/gallery/gallery-search-result-filter.js');
const { getGalleryGroupContents } = require('../src/gallery/gallery-group-contents.js');
const textNode = text => ({ type: 'text', text });
const search = (query, text) => matches(textNode(text), parse(query).nodeClauses);
const group = (id, x, y, width, height) => ({id,type:'group',x,y,width,height,label:'red blue'});
const positionedText = (id, text, x, y, width = 100, height = 100) => ({id,...textNode(text),x,y,width,height});

test('group contents include nested text and boundary-aligned nodes, excluding group objects and partial overlaps', () => {
  const outer = group('outer',0,0,1000,1000), middle = group('middle',100,100,700,700), inner = group('inner',200,200,400,400);
  const nodes = [outer,middle,inner,group('equal',200,200,400,400),
    positionedText('deep','red blue',350,250),positionedText('edge','red',900,900),
    positionedText('partial','red blue',990,990),positionedText('outside','red blue',1100,0),
    {id:'media',type:'file',file:'red blue.md',x:400,y:400,width:100,height:100}];
  assert.deepEqual(getGalleryGroupContents(outer,nodes).map(node=>node.id),['deep','edge','media']);
  for (const container of [middle,inner,nodes[3],group('overlap',300,200,400,400)]) {
    const contents = getGalleryGroupContents(container,nodes);
    assert(matches(container,parse('node:(blue red)').nodeClauses,contents));
    assert(matches(container,parse('nodeExact:(red blue)').nodeClauses,contents));
    assert(!contents.some(node=>node.type==='group'));
  }
  assert(!matches(outer,parse('node:(red blue)').nodeClauses,[]),'group labels alone cannot match');
});

test('group matching keeps terms, exact phrases and all clauses within one text descendant', () => {
  const container = group('group',0,0,1000,1000);
  const children = [textNode('red'),textNode('blue'),{type:'file',file:'red blue.md'},container];
  for (const query of ['node:(red blue)','nodeExact:(red blue)','node:(red) node:(blue)']) {
    assert(!matches(container,parse(query).nodeClauses,children),query);
  }
  children.push(textNode('BLUE\nred'));
  assert(matches(container,parse('node:(red blue)').nodeClauses,children));
  assert(!matches(container,parse('nodeExact:(red blue)').nodeClauses,children));
  children.push(textNode('red blue and green'));
  assert(matches(container,parse('nodeExact:(red blue) node:(green)').nodeClauses,children));
  assert(matches(container,[]));
});

test('node searches require every literal substring in one native text node, across lines and in any order', () => {
  assert(search('node:(red blue)', 'BLUE\n**colored**'));
  assert(!search('node:(red blue)', 'red'));
  assert(!search('node:(red blue)', 'blue'));
  assert(search('node:(don\'t red-blue 12.5)', "don't forget red-blue at 12.5"));
  assert(search('node:("red blue" green)', 'GREEN, then red blue'));
  assert(!search('node:("red blue" green)', 'red green blue'));
  for (const node of [null, {type:'group',label:'red blue'}, {type:'file',file:'red blue.md'}, {type:'text'}]) {
    assert(!matches(node, parse('node:(red blue)').nodeClauses));
  }
  assert(matches(null, []));
});

test('nodeExact searches a contiguous phrase, with literal spacing, punctuation and escaped quotes', () => {
  for (const query of ['nodeExact:(red blue)', 'NODEEXACT:("red blue")']) {
    assert(search(query, 'before RED BLUE after'));
    assert(!search(query, 'blue red'));
    assert(!search(query, 'red\nblue'));
    assert(!search(query, 'red and blue'));
  }
  assert(search('nodeExact:(red  blue)', 'red  blue'));
  assert(!search('nodeExact:(red  blue)', 'red blue'));
  assert(search('nodeExact:("say \\"hello\\" (now)")', 'Say "hello" (now)!'));
  assert(search('nodeExact:(don\'t wait)', "DON'T WAIT!"));
});

test('trailing filters preserve the base query and all clauses must match', () => {
  for (const base of [':Tag{name:Work}', '-:Tag{name:Work}', 'tags:Work', 'under:"entry:abc"', '(:Tag{name:A} OR :Tag{name:B})']) {
    for (const separator of [' ', ' AND ']) {
      const query = `${base}${separator}node:(red blue) AND nodeExact:(blue sky)`;
      const parsed = parse(query);
      assert.equal(parsed.baseQuery, base);
      assert(matches(textNode('red and blue sky'), parsed.nodeClauses));
      assert(!matches(textNode('red blue'), parsed.nodeClauses));
    }
  }
  for (const base of [':Tag{name:"node:(red blue)"}', '{node:"text",name:Work}', '"node:(red blue)"', 'MATCH (node) RETURN "node:(red)"', 'cypher:MATCH (n) RETURN n']) {
    assert.deepEqual(parse(base), {baseQuery:base,nodeClauses:[]});
  }
});

test('invalid filters fail clearly instead of silently changing the existing query', () => {
  for (const query of ['node:()', 'node:("")', 'nodeExact:("")', 'node:(red', 'node:("red)', 'node:red',
    'node:(red) extra', 'node:(red) OR node:(blue)', 'tag OR node:(red)', '-node:(red)',
    '(tag node:(red))', 'node:((red blue))', 'node:("red"blue)', 'nodeExact:("red" blue)']) {
    assert.throws(() => parse(query), undefined, query);
  }
});

test('completion stays off inside node payloads, including partial phrases, and resumes in graph properties', () => {
  for (const query of ['node:(red blue)', ':Tag{name:Work} node:("red blue")', 'nodeExact:(red blue)']) {
    const start = query.indexOf('red');
    for (let cursor = start; cursor <= query.lastIndexOf(')'); cursor++) assert.equal(completion(query, cursor), null);
  }
  for (const query of ['node:(red', 'node:("red', 'nodeExact:(red']) assert.equal(completion(query, query.length), null);
  assert.equal(completion(':Tag{name:"node:(red)"}', 17).kind, 'value');
  assert.equal(completion('node:(red) :Tag{name:Wo}', 22).kind, 'value');
});

test('node filters narrow include and exclude hit maps without expanding the database match', () => {
  const hits = new Map([['a.canvas', new Set(['tagged'])]]);
  const clauses = parse('node:(red blue)').nodeClauses;
  const match = (map, mode, id, text) => isGallerySearchMatch(map, mode, 'a.canvas', id, textNode(text), clauses);
  assert(match(hits, 'include', 'tagged', 'blue red'));
  assert(!match(hits, 'include', 'other', 'blue red'));
  assert(!match(hits, 'exclude', 'tagged', 'blue red'));
  assert(match(hits, 'exclude', 'unindexed', 'blue red'));
  assert(!match(hits, 'exclude', 'unindexed', 'blue'));
  assert(match(null, 'include', 'unindexed', 'blue red'));
});

function fixture() {
  const notices = [], errors = [], legacyQueries = [];
  const { CardGalleryView } = loadSource('src/views/CardGalleryView.js', {
    obsidian: { ItemView: class { async setState() {} }, Notice: class { constructor(message) { notices.push(message); } } },
    globals: { console: { error: (...args) => errors.push(args) } },
    mocks: {
      'src/gallery/gallery-path.js': {
        ...require('../src/gallery/gallery-path.js'),
        resolveGalleryFolder: (_vault, path) => ({configured:!!path,valid:true,path:path || ''})
      },
      'src/gallery/gallery-sort.js': {...require('../src/gallery/gallery-sort.js'),sortGalleryRecords: () => false},
      'src/gallery/gallery-image-dimensions.js': {prepareGalleryImageDimensions: async () => {}}
    }
  });
  const host = Object.create(CardGalleryView.prototype);
  const file = {path:'a.canvas',extension:'canvas'};
  const nodes = [textNode('red blue'), textNode('blue\nred'), textNode('red'), {type:'group',label:'red blue'}, {type:'file',file:'gallery/red blue.png'}]
    .map((node,index) => ({id:String(index),x:0,y:0,width:100,height:100,...node}));
  const media = {path:'gallery/red blue.png',name:'red blue.png',extension:'png'};
  const grid = {isConnected:true};
  let query = '';
  const editor = {state:{doc:{toString:() => query}}};
  Object.assign(host, {
    plugin: {
      galleryPath:'gallery',textZoom:3,groupZoom:3,mediaZoom:3,fileZoom:3,showCanvasMediaFileNodes:true,
      savedPreviewGalleries:[],saveSettings:async()=>{},
      db:{data:{entries:[{id:'entry',canvas_path:'a.canvas',node_id:'0'}],tags:[{id:'work',name:'Work'}],tag_entries:[{entry_id:'entry',tag_id:'work'}]}},
      searchEntries:async (_scope, query) => {legacyQueries.push(query);return [{canvas_path:'a.canvas',node_id:'0'}];}
    },
    app:{vault:{getFiles:()=>[file,media],cachedRead:async()=>JSON.stringify({nodes}),adapter:{}},metadataCache:{getFirstLinkpathDest:()=>media}},
    _searchRequestId:0, activeSearchHitMode:'include', activeNodeSearchClauses:[],
    gridContainer:{isConnected:true,clientWidth:700,empty(){},createDiv:()=>grid},
    renderedGalleryCards:new Map(),galleryCardDescriptors:new Map(),
    clearGalleryCardLayouts(){},attachGalleryGridInteractions(){},commitGalleryCardCatalog(){},scheduleGalleryLayout(){},
    startVirtualGallery(_grid, records){this.records=records;}
  });
  return {host,editor,nodes,notices,errors,legacyQueries,async submit(text){query=text;await host.submitQuery(editor);await host.renderGallery();}};
}

test('gallery submission and rendering include unindexed text, narrow tag/legacy results, refresh content and clear filters', async () => {
  const f = fixture();
  const ids = () => f.host.records.map(record=>record.node?.id || 'standalone');
  await f.submit('node:(red blue)');
  assert.equal(f.host.activeSearchHits,null);
  assert.deepEqual(ids(),['0','1','3']);
  await f.submit(':Tag{name:Work} node:(red blue)');
  assert.deepEqual(ids(),['0']);
  await f.submit('-:Tag{name:Work} node:(red blue)');
  assert.deepEqual(ids(),['1','3']);
  await f.submit('tags:Work AND nodeExact:(red blue)');
  assert.deepEqual(f.legacyQueries,['tags:Work']);
  assert.deepEqual(ids(),['0']);
  await f.submit('nodeExact:(red blue)');
  f.nodes[0].text='no longer matches';
  await f.host.renderGallery();
  assert.deepEqual(ids(),[]);
  await f.submit('');
  assert.deepEqual(f.host.activeNodeSearchClauses,[]);
  assert(ids().includes('standalone'));
  assert(ids().includes('3'));
  assert.deepEqual(f.errors,[]);
});

test('gallery group search uses descendant text and group tag hits, refreshes geometry, and preserves the full preview', async () => {
  const f = fixture();
  const outer = group('outer',0,0,1000,1000), middle = group('middle',100,100,700,700), inner = group('inner',200,200,400,400);
  const leaf = positionedText('leaf','red blue sky',250,250);
  const other = positionedText('other','red',50,50);
  const media = {id:'media',type:'file',file:'gallery/red blue.png',x:400,y:400,width:100,height:100};
  f.nodes.splice(0,f.nodes.length,outer,middle,inner,leaf,other,media);
  f.host.plugin.db.data.entries=[{id:'group-entry',canvas_path:'a.canvas',node_id:'outer'}];
  f.host.plugin.db.data.tag_entries=[{entry_id:'group-entry',tag_id:'work'}];
  const ids = () => f.host.records.map(record=>record.node?.id || 'standalone');
  await f.submit('node:(red blue)');
  assert.deepEqual(ids(),['outer','middle','inner','leaf']);
  const preview=f.host.records.find(record=>record.node.id==='outer');
  assert.deepEqual(preview.children.map(child=>child.id),['leaf','other','media'],'keep unmatched and media nodes in matching previews');
  await f.submit(':Tag{name:Work} nodeExact:(red blue)');
  assert.deepEqual(ids(),['outer'],'only the group needs a database tag match');
  f.host.plugin.db.data.entries[0].node_id='leaf';
  await f.submit(':Tag{name:Work} nodeExact:(red blue)');
  assert.deepEqual(ids(),['leaf'],'a child tag does not make the group satisfy the base query');
  await f.submit('node:(red blue)');
  leaf.x=1200;
  await f.host.renderGallery();
  assert.deepEqual(ids(),['leaf'],'moving the matching node outside removes all its former groups');
  leaf.x=250; leaf.text='red only';
  await f.host.renderGallery();
  assert.deepEqual(ids(),[]);
  leaf.text='red blue sky';
  f.host.plugin.textZoom=0;
  await f.host.renderGallery();
  assert.deepEqual(ids(),['outer','middle','inner'],'hidden text cards still supply group search content');
  f.host.plugin.textZoom=3;f.host.plugin.groupZoom=0;
  await f.host.renderGallery();
  assert.deepEqual(ids(),['leaf']);
  f.host.plugin.groupZoom=3;
  await f.submit('');
  assert(ids().includes('outer') && ids().includes('other') && ids().includes('media') && ids().includes('standalone'));
  assert.deepEqual(f.errors,[]);
});

test('malformed submissions show the query notice and hide results; restored gallery state clears old clauses', async () => {
  const f = fixture();
  await f.submit('node:(red)');
  await f.submit('node:()');
  assert.equal(f.notices.length,1);
  assert.match(f.notices[0],/^Query Error:/);
  assert.deepEqual(f.host.records,[]);
  f.host.activeNodeSearchClauses=parse('node:(red)').nodeClauses;
  f.host.leaf={updateHeader(){}};
  await f.host.setState({unsavedGalleryState:{name:'Restored',searchQuery:'nodeExact:(blue red)',settings:{}}});
  assert.deepEqual(f.host.activeNodeSearchClauses,[]);
  assert.equal(f.host.getGallerySearchQuery(),'nodeExact:(blue red)');
});
