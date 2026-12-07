const { nodeCreatedAtText } = require('../../domain/node-created-at.js');

function renderNodeCreatedAt(container, properties) {
  const doc = container.ownerDocument;
  const row = doc.createElement('div');
  row.className = 'tagstudio-node-created-at';
  const label = doc.createElement('span');
  label.textContent = 'Date created: ';
  const value = doc.createElement('span');
  value.textContent = nodeCreatedAtText(properties);
  row.append(label, value);
  container.appendChild(row);
  return row;
}
module.exports = { renderNodeCreatedAt };
