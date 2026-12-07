"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Copyright 2026 The MathWorks, Inc.
const vscode_1 = require("vscode");
class BaseService extends vscode_1.Disposable {
    constructor() {
        super(() => {
            // Clean up owned disposables when the owning service is disposed
            this._owned.forEach(disposable => disposable.dispose());
            this._owned = [];
        });
        this._owned = [];
    }
    /**
     * Own the cleanup of the provided disposable. When this service is disposed,
     * all owned disposables will be disposed as well.
     *
     * @param disposable The disposable to clean up at service disposal.
     */
    own(...disposables) {
        disposables.forEach(disposable => this._owned.push(disposable));
    }
}
exports.default = BaseService;
//# sourceMappingURL=BaseService.js.map