const { Plugin } = require('obsidian');
const { registerCanvasEmacs } = require('./canvas-emacs');

module.exports = class CanvasEmacsPlugin extends Plugin {
  onload() {
    registerCanvasEmacs(this);
  }
};
