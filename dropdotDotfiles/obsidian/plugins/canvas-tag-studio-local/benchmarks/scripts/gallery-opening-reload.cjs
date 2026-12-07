// Reload without changing enabled-plugin settings; preserve user gallery state.
// Fresh matrices defer restoring galleries until after sampling, so their image
// geometry does not warm the newly loaded plugin's metadata cache first.
const fs = require('node:fs');
exports.run = async (app, options = {}) => {
  const workspace = app.workspace, type = 'tagstudio-preview-gallery-view';
  const original = workspace.activeLeaf, previousPlugin = app.plugins.plugins['canvas-filter'];
  const ownerLeaf = previousPlugin.gallerySelectionOwner?.leaf;
  const focused = previousPlugin.focusedGalleryCard;
  const focusLeaf = focused?.gallery?.leaf, focusedKey = focused?.key;
  const saved = workspace.getLeavesOfType(type).filter(leaf => typeof leaf.view.renderGallery === 'function').map(leaf => ({
    leaf, state: leaf.view.getState(), selected: [...leaf.view.selectedGalleryCardKeys],
    latest: leaf.view.latestSelectedGalleryCardKey,
    scroll: leaf.view._virtualGallery?.scrollRoot.scrollTop || 0,
    searchFocused: !!leaf.view.searchEditorView?.hasFocus,
    gridFocused: leaf.view.gridContainer === document.activeElement
  }));
  const otherViews=[];
  workspace.iterateAllLeaves(leaf=>{
    const type=leaf.view?.getViewType();
    if(type?.startsWith('tagstudio-')&&type!=='tagstudio-preview-gallery-view') {
      otherViews.push({leaf,type,state:leaf.view.getState()});
    }
  });
  fs.writeFileSync('/tmp/gallery-opening-layout.json', JSON.stringify(workspace.getLayout(), null, 2));
  fs.writeFileSync('/tmp/gallery-opening-live-data.json', JSON.stringify(previousPlugin.db.data));
  let restored = false;
  const restoreViews = async () => {
    if (restored) return;
    restored = true;
    for(const row of otherViews){
      if(!row.leaf.parent||typeof app.viewRegistry.getViewCreatorByType(row.type)!=='function')continue;
      await row.leaf.setViewState({type:row.type,state:row.state,active:false});
      await row.leaf.loadIfDeferred?.();
    }
    for (const row of saved) {
      if (!row.leaf.parent) continue;
      await row.leaf.setViewState({ type, state: row.state, active: false });
      await row.leaf.loadIfDeferred?.();
      const end = Date.now() + 10000;
      while (!row.leaf.view._virtualGallery?.index && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
      const view = row.leaf.view;
      if (view._virtualGallery) {
        await view._virtualGallery.ready;
        view.selectedGalleryCardKeys = new Set(row.selected);
        view.latestSelectedGalleryCardKey = row.latest;
        view.updateRenderedGallerySelection();
        view._virtualGallery.scrollRoot.scrollTop = row.scroll;
      }
    }
    const plugin = app.plugins.plugins['canvas-filter'];
    if (ownerLeaf?.view?.renderGallery) plugin.gallerySelectionOwner = ownerLeaf.view;
    const descriptor = focusLeaf?.view?.galleryCardDescriptors?.get(focusedKey);
    if (descriptor) plugin.setFocusedGalleryCard(focusLeaf.view, descriptor);
    if (original?.parent) await workspace.revealLeaf(original);
    const focusState = saved.find(row => row.leaf === original);
    if (focusState?.searchFocused) original.view.searchEditorView?.focus();
    else if (focusState?.gridFocused) original.view.gridContainer?.focus({ preventScroll: true });
  };
  if(options.deferRestore){
    // Registration can automatically awaken deferred user galleries. Park
    // their leaves during the timed sample, then restore the captured states.
    for(const row of [...saved,...otherViews]){
      if(row.leaf.parent)await row.leaf.setViewState({type:'empty',active:false});
    }
  }
  await app.plugins.disablePlugin('canvas-filter');
  const started=performance.now();
  await app.plugins.enablePlugin('canvas-filter');
  // onload deliberately starts embedded storage later. enablePlugin returning
  // does not mean view factories/commands are registered or DB loading ended.
  const deadline=Date.now()+30000;
  while((!app.plugins.plugins['canvas-filter']?._tagStudioRuntimeRegistered
    || typeof app.viewRegistry.getViewCreatorByType(type)!=='function')&&Date.now()<deadline) {
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  if(typeof app.viewRegistry.getViewCreatorByType(type)!=='function')throw new Error('Gallery runtime did not become ready after reload');
  const pluginReadyMs=performance.now()-started;
  if (!options.deferRestore) await restoreViews();
  return { restored: saved.length, pluginReadyMs, entries: app.plugins.plugins['canvas-filter'].db.data.entries.length, restoreViews };
};
