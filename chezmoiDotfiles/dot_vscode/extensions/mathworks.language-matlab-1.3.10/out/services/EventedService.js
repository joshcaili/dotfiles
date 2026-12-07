"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Copyright 2026 The MathWorks, Inc.
const EventEmitter = require("events");
const BaseService_1 = require("./BaseService");
const vscode_1 = require("vscode");
/**
 * Base class for services which also wish to expose EventEmitter APIs.
 */
class EventedService extends BaseService_1.default {
    constructor() {
        super(...arguments);
        this.eventEmitter = new EventEmitter();
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    emit(eventName, ...args) {
        return this.eventEmitter.emit(eventName, ...args);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on(event, listener) {
        this.eventEmitter.on(event, listener);
        return new vscode_1.Disposable(() => this.eventEmitter.removeListener(event, listener));
    }
}
exports.default = EventedService;
//# sourceMappingURL=EventedService.js.map