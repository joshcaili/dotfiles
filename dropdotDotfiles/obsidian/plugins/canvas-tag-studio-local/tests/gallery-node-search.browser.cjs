const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { withBrowser } = require('./helpers/gallery-browser.cjs');
const root = path.resolve(__dirname, '..');

test('native node text bypasses autocomplete and Enter submits the unchanged gallery query', async () => {
  const bundle = (await esbuild.build({
    stdin: { resolveDir: root, contents: `
      window.mountSearch = require('./src/ui/search/CodeMirrorSearchInput.js').mountCodeMirrorSearchInput;
      window.autocomplete = require('@codemirror/autocomplete');
      window.catalog = require('./src/ui/search/gallery-search-completions.js').gallerySearchCompletionCatalog([
        {entityType:'tag',rawId:'red',name:'Red blue',labels:['Tag']}
      ]);
    ` },
    bundle:true,write:false,platform:'browser',external:['crypto','fs','path'],
    plugins:[{name:'obsidian-adapter',setup(build){
      build.onResolve({filter:/^obsidian$/},()=>({path:'obsidian',namespace:'adapter'}));
      build.onLoad({filter:/.*/,namespace:'adapter'},()=>({contents:`
        exports.prepareFuzzySearch = query => value => value.toLowerCase().includes(query.toLowerCase()) ? {score:1} : null;
      `}));
    }}]
  })).outputFiles[0].text;
  await withBrowser(async ({evaluate,send,wait}) => {
    await evaluate(`(() => {
      ${bundle}
      document.body.innerHTML = '<div id="search"></div>';
      window.submissions = [];
      window.search = mountSearch(document.getElementById('search'), {
        autoFocus:false, getCompletionCatalog:()=>catalog,
        onSubmit:view=>submissions.push(view.state.doc.toString())
      });
    })()`);
    for (const query of ['node:(red blue)', ':Tag{name:Work} nodeExact:("red blue")', 'node:("red']) {
      await evaluate(`(() => {
        search.setValue(${JSON.stringify(query)});
        search.view.dispatch({selection:{anchor:${query.endsWith(')') ? query.length-1 : query.length}}});
        search.focus();
        autocomplete.startCompletion(search.view);
      })()`);
      await wait(150);
      assert.equal(await evaluate('autocomplete.completionStatus(search.view.state)'),null);
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      assert.deepEqual(await evaluate('submissions.splice(0)'),[query]);
    }
    await evaluate(`(() => {
      search.setValue(':Tag{name:Red}');
      search.view.dispatch({selection:{anchor:13}});
      autocomplete.startCompletion(search.view);
    })()`);
    await wait(150);
    assert.equal(await evaluate('autocomplete.completionStatus(search.view.state)'),'active');
    await evaluate('search.destroy()');
  });
});
