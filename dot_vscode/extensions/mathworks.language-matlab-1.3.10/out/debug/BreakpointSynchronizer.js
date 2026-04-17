"use strict";
// Copyright 2026 The MathWorks, Inc.
Object.defineProperty(exports, "__esModule", { value: true });
const vscode = require("vscode");
const MVM_1 = require("../commandwindow/MVM");
class BreakpointSynchronizer {
    constructor(_mvm, _requestDispatcher) {
        this._mvm = _mvm;
        this._requestDispatcher = _requestDispatcher;
        this._tracking = false;
        this._listeners = [];
        this._timer = null;
        this._forcedOff = true;
        this._dirtyFiles = new Set();
        this._mvm.on(MVM_1.MVM.Events.stateChanged, (oldState, newState) => {
            if (this._forcedOff) {
                return;
            }
            if (newState !== MVM_1.MatlabMVMConnectionState.DISCONNECTED) {
                this._startTracking();
            }
            else {
                this._stopTracking();
            }
        });
    }
    disable() {
        this._forcedOff = true;
        this._stopTracking();
    }
    enable() {
        this._forcedOff = false;
        this._maybeStartTracking();
    }
    _maybeStartTracking() {
        if (this._mvm.getMatlabState() !== MVM_1.MatlabMVMConnectionState.DISCONNECTED) {
            this._startTracking();
        }
    }
    _startTracking() {
        if (this._tracking) {
            return;
        }
        this._tracking = true;
        this._listeners = [];
        this._listeners.push(vscode.debug.onDidChangeBreakpoints((event) => {
            event.added.filter((b) => b instanceof vscode.SourceBreakpoint).forEach((breakpoint) => {
                this._dirtyFiles.add(breakpoint.location.uri.fsPath);
            });
            event.changed.filter((b) => b instanceof vscode.SourceBreakpoint).forEach((breakpoint) => {
                this._dirtyFiles.add(breakpoint.location.uri.fsPath);
            });
            event.removed.filter((b) => b instanceof vscode.SourceBreakpoint).forEach((breakpoint) => {
                this._dirtyFiles.add(breakpoint.location.uri.fsPath);
            });
            this._triggerUpdate();
        }));
        this._listeners.push(vscode.workspace.onDidSaveTextDocument((event) => {
            if (this._dirtyFiles.has(event.uri.fsPath)) {
                this._triggerUpdate();
            }
        }));
        this._handleBreakpointsChanged(true);
    }
    _triggerUpdate() {
        if (this._timer == null) {
            this._timer = setTimeout(this._handleBreakpointsChanged.bind(this, false), 1000);
        }
    }
    /**
     * On breakpoint change, send relevant breakpoint update events to the server as though they were DAP events.
     * @param refreshAll
     */
    _handleBreakpointsChanged(refreshAll = true) {
        this._timer = null;
        const breakpointRequests = {};
        const createSetBreakpointRequest = (path) => ({
            arguments: {
                source: {
                    path: path
                },
                breakpoints: []
            },
            type: 'request',
            command: 'setBreakpoints',
            seq: 0
        });
        // Untitled and dirty files should not be included in the updates.
        const ignoredFiles = new Set();
        vscode.workspace.textDocuments.forEach((document) => {
            if (document.isDirty || document.isUntitled) {
                ignoredFiles.add(document.uri.fsPath);
            }
        });
        // Create empty breakpoint request for each file that we have had breakpoint change events for (and that are not ignored).
        const relevantDirtyFilePaths = Array.from(this._dirtyFiles.values()).filter((path) => !ignoredFiles.has(path));
        relevantDirtyFilePaths.forEach((path) => {
            breakpointRequests[path] = createSetBreakpointRequest(path);
        });
        // For each breakpoint in VS Code, optionally filter out based on whether we are doing a full refresh, or only sending changed breakpoints.
        vscode.debug.breakpoints.filter((b) => b instanceof vscode.SourceBreakpoint).filter((breakpoint) => {
            const path = breakpoint.location.uri.fsPath;
            if (refreshAll) {
                return true;
            }
            else {
                return this._dirtyFiles.has(path) && !ignoredFiles.has(path);
            }
        })
            .forEach((breakpoint) => {
            var _a;
            // For each breakpoint, update the request structure with the current data.
            const path = breakpoint.location.uri.fsPath;
            if (breakpointRequests[path] === undefined) {
                breakpointRequests[path] = createSetBreakpointRequest(path);
            }
            (_a = breakpointRequests[path].arguments.breakpoints) === null || _a === void 0 ? void 0 : _a.push({
                line: breakpoint.location.range.start.line + 1,
                condition: breakpoint.condition,
                hitCondition: breakpoint.hitCondition,
                logMessage: breakpoint.logMessage
            });
        });
        // Send each request object to the MATLAB Debug Adaptor
        Object.values(breakpointRequests).forEach((request) => {
            this._requestDispatcher(request);
        });
        // The remoev any handled files from the list of dirty files.
        relevantDirtyFilePaths.forEach((path) => {
            this._dirtyFiles.delete(path);
        });
    }
    _stopTracking() {
        this._tracking = false;
        this._dirtyFiles.clear();
        this._listeners.forEach((listener) => listener.dispose());
        this._listeners = [];
    }
    dispose() {
        if (this._timer != null) {
            clearTimeout(this._timer);
        }
        this._stopTracking();
    }
}
exports.default = BreakpointSynchronizer;
//# sourceMappingURL=BreakpointSynchronizer.js.map