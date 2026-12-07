"use strict";
// Copyright 2024-2025 The MathWorks, Inc.
Object.defineProperty(exports, "__esModule", { value: true });
const NotificationService_1 = require("../notifications/NotificationService");
const MVM_1 = require("./impl/MVM");
/**
 * Provides an interface for sending evals and fevals and listening to the results.
 */
class MVMServer {
    constructor(mvm, notificationService) {
        this._mvm = mvm;
        this._notificationService = notificationService;
        this._setupListeners();
        // Set up connection notification listeners
        this._notificationService.registerNotificationListener(NotificationService_1.Notification.MVMEvalRequest, this._doEval.bind(this));
        this._notificationService.registerNotificationListener(NotificationService_1.Notification.MVMFevalRequest, this._doFeval.bind(this));
        this._notificationService.registerNotificationListener(NotificationService_1.Notification.MVMInterruptRequest, this._doInterrupt.bind(this));
        this._notificationService.registerNotificationListener(NotificationService_1.Notification.MVMSetBreakpointRequest, this._doSetBreakpoint.bind(this));
        this._notificationService.registerNotificationListener(NotificationService_1.Notification.MVMClearBreakpointRequest, this._doClearBreakpoint.bind(this));
        this._notificationService.registerNotificationListener(NotificationService_1.Notification.MVMUnpauseRequest, this._doUnpause.bind(this));
    }
    _setupListeners() {
        this._mvm.on(MVM_1.IMVM.Events.stateChange, this._handleMvmStateChange.bind(this));
        this._mvm.on(MVM_1.IMVM.Events.output, this._handleOutput.bind(this));
        this._mvm.on(MVM_1.IMVM.Events.clc, this._handleClc.bind(this));
        this._mvm.on(MVM_1.IMVM.Events.promptChange, this._handlePromptChange.bind(this));
    }
    _handleMvmStateChange(state, release) {
        this._notificationService.sendNotification(NotificationService_1.Notification.MVMStateChange, { state, release });
    }
    _doEval(data) {
        var _a;
        const requestId = data.requestId;
        if (requestId === undefined) {
            return;
        }
        void ((_a = this._mvm.eval(data.command, data.isUserEval, data.capabilitiesToRemove)) === null || _a === void 0 ? void 0 : _a.then(() => {
            this._notificationService.sendNotification(NotificationService_1.Notification.MVMEvalComplete, {
                requestId
            });
        }));
    }
    _doFeval(data) {
        var _a;
        const requestId = data.requestId;
        if (requestId === undefined) {
            return;
        }
        void ((_a = this._mvm.feval(data.functionName, data.nargout, data.args, data.isUserEval, data.capabilitiesToRemove)) === null || _a === void 0 ? void 0 : _a.then((result) => {
            this._notificationService.sendNotification(NotificationService_1.Notification.MVMFevalComplete, {
                requestId,
                result
            });
        }));
    }
    _doSetBreakpoint(data) {
        var _a;
        const requestId = data.requestId;
        if (requestId === undefined) {
            return;
        }
        void ((_a = this._mvm.setBreakpoint(data.fileName, data.lineNumber, data.condition, data.anonymousIndex)) === null || _a === void 0 ? void 0 : _a.then((result) => {
            this._notificationService.sendNotification(NotificationService_1.Notification.MVMSetBreakpointComplete, {
                requestId,
                result
            });
        }));
    }
    _doClearBreakpoint(data) {
        var _a;
        const requestId = data.requestId;
        if (requestId === undefined) {
            return;
        }
        void ((_a = this._mvm.clearBreakpoint(data.fileName, data.lineNumber, data.condition, data.anonymousIndex)) === null || _a === void 0 ? void 0 : _a.then((result) => {
            this._notificationService.sendNotification(NotificationService_1.Notification.MVMClearBreakpointComplete, {
                requestId,
                result
            });
        }));
    }
    _doInterrupt() {
        this._mvm.interrupt();
    }
    _doUnpause() {
        this._mvm.unpause();
    }
    _handleOutput(data) {
        this._notificationService.sendNotification(NotificationService_1.Notification.MVMText, data);
    }
    _handleClc() {
        this._notificationService.sendNotification(NotificationService_1.Notification.MVMClc);
    }
    _handlePromptChange(state, isIdle) {
        this._notificationService.sendNotification(NotificationService_1.Notification.MVMPromptChange, {
            state,
            isIdle
        });
    }
}
exports.default = MVMServer;
//# sourceMappingURL=MVMServer.js.map