"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Copyright 2026 The MathWorks, Inc.
const vscode_1 = require("vscode");
const BaseService_1 = require("../services/BaseService");
class MultiClientNotifier extends BaseService_1.default {
    constructor(notifier) {
        super();
        this._callbacks = {};
        this._notifier = notifier;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendNotification(tag, data) {
        this._notifier.sendNotification(tag, data);
    }
    onNotification(tag, callback) {
        if (!(tag in this._callbacks)) {
            this._callbacks[tag] = [];
            this.own(this._notifier.onNotification(tag, this._handler.bind(this, tag)));
        }
        const callbacks = this._callbacks[tag];
        callbacks.push(callback);
        return new vscode_1.Disposable(() => {
            const index = callbacks.indexOf(callback);
            if (index > -1) {
                callbacks.splice(index, 1);
            }
        });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    _handler(tag, data) {
        this._callbacks[tag].forEach((callback) => {
            callback(data);
        }, this);
    }
}
exports.default = MultiClientNotifier;
//# sourceMappingURL=MultiClientNotifier.js.map