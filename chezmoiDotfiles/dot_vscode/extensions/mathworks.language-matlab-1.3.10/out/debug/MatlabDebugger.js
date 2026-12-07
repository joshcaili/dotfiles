"use strict";
// Copyright 2024-2026 The MathWorks, Inc.
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
const vscode = require("vscode");
const BreakpointSynchronizer_1 = require("./BreakpointSynchronizer");
const MatlabDebugAdaptor_1 = require("./MatlabDebugAdaptor");
const MVM_1 = require("../commandwindow/MVM");
const BaseService_1 = require("../services/BaseService");
class MatlabDebugger extends BaseService_1.default {
    constructor(_mvm, notifier, _telemetryLogger, _terminalService) {
        var _a, _b;
        super();
        this._mvm = _mvm;
        this._telemetryLogger = _telemetryLogger;
        this._terminalService = _terminalService;
        this._shouldAutoStart = false;
        this._hasSentNotification = false;
        this._adaptor = new MatlabDebugAdaptor_1.default(_mvm, notifier);
        this._breakpointSynchronizer = new BreakpointSynchronizer_1.default(_mvm, this._adaptor.dispatchRequest.bind(this._adaptor));
        this._initialize();
        this._shouldAutoStart = (_b = (_a = vscode.workspace.getConfiguration('MATLAB')) === null || _a === void 0 ? void 0 : _a.get('startDebuggerAutomatically')) !== null && _b !== void 0 ? _b : false;
        if (this._shouldAutoStart) {
            this._breakpointSynchronizer.enable();
        }
        else {
            this._breakpointSynchronizer.disable();
        }
        vscode.workspace.onDidChangeConfiguration((event) => __awaiter(this, void 0, void 0, function* () {
            var _a, _b;
            if (event.affectsConfiguration('MATLAB.startDebuggerAutomatically')) {
                this._shouldAutoStart = (_b = (_a = vscode.workspace.getConfiguration('MATLAB')) === null || _a === void 0 ? void 0 : _a.get('startDebuggerAutomatically')) !== null && _b !== void 0 ? _b : false;
                if (this._shouldAutoStart) {
                    this._breakpointSynchronizer.enable();
                    void this._maybeStartDebugger();
                }
                else {
                    this._breakpointSynchronizer.disable();
                }
            }
        }));
    }
    _initialize() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const outerThis = this;
        this.own(vscode.debug.registerDebugConfigurationProvider('matlab', {
            resolveDebugConfiguration(folder, config, token) {
                config.name = 'matlab';
                config.type = 'matlab';
                config.request = 'launch';
                return config;
            }
        }), vscode.debug.registerDebugAdapterDescriptorFactory('matlab', {
            createDebugAdapterDescriptor(_session) {
                return new vscode.DebugAdapterInlineImplementation(outerThis._adaptor);
            }
        }), vscode.debug.onDidStartDebugSession((session) => __awaiter(this, void 0, void 0, function* () {
            if (session.type !== 'matlab') {
                return;
            }
            if (this._activeSession != null) {
                void vscode.debug.stopDebugging(session);
            }
            session.name = 'MATLAB';
            const isInvalidToStartSession = vscode.workspace.getConfiguration('MATLAB').get('matlabConnectionTiming') === 'never';
            if (isInvalidToStartSession && this._mvm.getMatlabState() === MVM_1.MatlabMVMConnectionState.DISCONNECTED) {
                void vscode.debug.stopDebugging(session);
                return;
            }
            void this._terminalService.openTerminalOrBringToFront();
        })), vscode.debug.onDidTerminateDebugSession((session) => __awaiter(this, void 0, void 0, function* () {
            if (this._activeSession === session) {
                this._activeSession = undefined;
            }
        })));
        // API not present prior to VS Code version 1.92
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (vscode.debug.onDidChangeActiveStackItem !== undefined) {
            this.own(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            vscode.debug.onDidChangeActiveStackItem((frame) => {
                if (this._activeSession == null || this._activeSession !== frame.session || frame.frameId === undefined) {
                    return;
                }
                // This can be undefined when continuing in the debugger.
                if (frame.frameId !== undefined) {
                    frame.session.customRequest('StackChange', { frame: frame.frameId });
                }
            }));
        }
        this.own(
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        this._mvm.on(MVM_1.MVM.Events.stateChanged, this._handleMvmStateChange.bind(this)), 
        // eslint-disable-next-line @typescript-eslint/no-misused-promises
        this._mvm.on(MVM_1.MVM.Events.debuggingStateChanged, this._handleMatlabDebuggingStateChange.bind(this)));
    }
    _handleMvmStateChange(oldState, newState) {
        if (newState === MVM_1.MatlabMVMConnectionState.CONNECTED && oldState === MVM_1.MatlabMVMConnectionState.DISCONNECTED) {
            void vscode.commands.executeCommand('setContext', 'matlab.isDebugging', false);
        }
        else if (newState === MVM_1.MatlabMVMConnectionState.DISCONNECTED) {
            void vscode.commands.executeCommand('setContext', 'matlab.isDebugging', false);
            this._adaptor.handleDisconnect();
            void vscode.debug.stopDebugging(this._activeSession);
        }
    }
    _handleMatlabDebuggingStateChange(isDebugging) {
        void vscode.commands.executeCommand('setContext', 'matlab.isDebugging', isDebugging);
        if (!isDebugging) {
            return;
        }
        void this._maybeStartDebugger();
    }
    _maybeStartDebugger() {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this._shouldAutoStart || !this._mvm.isDebugging()) {
                return;
            }
            if (this._activeSession !== undefined) {
                return;
            }
            if (!this._hasSentNotification) {
                this._hasSentNotification = true;
                this._telemetryLogger.logEvent({
                    eventKey: 'ML_VS_CODE_ACTIONS',
                    data: {
                        action_type: 'debuggerStarted',
                        result: ''
                    }
                });
            }
            const debuggerConfiguration = {
                parentSession: undefined,
                compact: true,
                suppressDebugStatusbar: false,
                suppressDebugToolbar: false,
                suppressDebugView: false
            };
            yield vscode.debug.startDebugging(undefined, {
                name: 'matlab',
                type: 'matlab',
                request: 'launch'
            }, debuggerConfiguration);
        });
    }
    dispose() {
        this._adaptor.dispose_temp();
        this._breakpointSynchronizer.dispose();
        super.dispose();
    }
}
exports.default = MatlabDebugger;
//# sourceMappingURL=MatlabDebugger.js.map