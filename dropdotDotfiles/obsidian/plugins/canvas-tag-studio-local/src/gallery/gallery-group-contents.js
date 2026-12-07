"use strict";

// Canvas groups have bounds rather than child references. Scanning the flat
// node list also includes text/media within any fully nested groups.
function getGalleryGroupContents(group, nodes) {
  return nodes.filter(node => node.type !== "group"
    && node.x >= group.x && node.y >= group.y
    && node.x + node.width <= group.x + group.width
    && node.y + node.height <= group.y + group.height);
}

module.exports = { getGalleryGroupContents };
