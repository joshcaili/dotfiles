const named = {
  Enter: 'RET', Tab: 'TAB', Backspace: 'DEL', Delete: '<delete>', Escape: '<escape>',
  ArrowLeft: '<left>', ArrowRight: '<right>', ArrowUp: '<up>', ArrowDown: '<down>',
  Home: '<home>', End: '<end>', PageUp: '<prior>', PageDown: '<next>', ' ': 'SPC',
};
function emacsKey(event) {
  let key = named[event.key] || (/^F\d+$/.test(event.key) ? `<${event.key.toLowerCase()}>` : null);
  if (!key && [...event.key].length === 1) key = event.key;
  if (!key) return null;
  let prefix = '';
  if (event.ctrlKey) prefix += 'C-';
  if (event.altKey) prefix += 'M-';
  if (event.metaKey) prefix += 's-';
  if (event.shiftKey && (named[event.key] || /^F\d+$/.test(event.key))) prefix += 'S-';
  return prefix + key;
}
module.exports = { emacsKey };
