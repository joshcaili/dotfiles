/**
 * Internal wrapper for the custom single-threaded LadybugDB WASM build.
 *
 * Obsidian's renderer advertises itself as a web environment to Emscripten,
 * so allowing the generated loader to locate its .wasm file would make it use
 * fetch(file://...), which Electron rejects.  Supplying the bytes through the
 * CommonJS filesystem bridge keeps initialization in-process and avoids both
 * file-URL loading and Worker creation.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const importedFactory = require("../ladybug-idbfs/lbug_wasm.js");
const lbugFactory = importedFactory && (importedFactory.default || importedFactory);

class LbugRuntime {
  constructor() {
    this._lbug = null;
    this._initPromise = null;
  }

  async init() {
    if (this._lbug) return this._lbug;
    if (!this._initPromise) {
      if (typeof lbugFactory !== "function") {
        throw new Error("Invalid custom LadybugDB WASM factory");
      }
      const wasmPath = path.join(__dirname, "..", "ladybug-idbfs", "lbug_wasm.wasm");
      let wasmBinary;
      try {
        wasmBinary = fs.readFileSync(wasmPath);
      } catch (error) {
        throw new Error("Unable to read bundled LadybugDB WASM: " + (error && error.message ? error.message : error));
      }
      this._initPromise = Promise.resolve(lbugFactory({ wasmBinary }))
        .then((module) => {
          this._lbug = module;
          return module;
        })
        .catch((error) => {
          this._initPromise = null;
          throw error;
        });
    }
    return this._initPromise;
  }

  checkInit() {
    if (!this._lbug) {
      throw new Error("The WebAssembly module is not initialized.");
    }
  }

  getVersion() {
    this.checkInit();
    return this._lbug.getVersion();
  }

  getStorageVersion() {
    this.checkInit();
    return this._lbug.getStorageVersion();
  }

  getFS() {
    this.checkInit();
    return this._lbug.FS;
  }

  getWasmMemory() {
    this.checkInit();
    return this._lbug.wasmMemory;
  }

  getModule() {
    this.checkInit();
    return this._lbug;
  }
}

module.exports = new LbugRuntime();
