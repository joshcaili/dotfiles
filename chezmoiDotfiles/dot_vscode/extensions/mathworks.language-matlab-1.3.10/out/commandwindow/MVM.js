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
exports.MVM = exports.MatlabMVMConnectionState = void 0;
const Notifications_1 = require("../notifications/Notifications");
const EventedService_1 = require("../services/EventedService");
const ResolvablePromise_1 = require("../utils/ResolvablePromise");
/**
 * The current state of MATLAB
 */
var MatlabMVMConnectionState;
(function (MatlabMVMConnectionState) {
    MatlabMVMConnectionState["DISCONNECTED"] = "disconnected";
    MatlabMVMConnectionState["CONNECTED"] = "connected";
})(MatlabMVMConnectionState || (exports.MatlabMVMConnectionState = MatlabMVMConnectionState = {}));
var Events;
(function (Events) {
    Events["clc"] = "clc";
    Events["output"] = "output";
    Events["promptChange"] = "promptChange";
    Events["stateChanged"] = "stateChanged";
    Events["debuggingStateChanged"] = "debuggingStateChanged";
})(Events || (Events = {}));
/**
 * A clientside implementation of MATLAB
 */
class MVM extends EventedService_1.default {
    constructor(_notifier) {
        super();
        this._notifier = _notifier;
        this._requestMap = {};
        this._currentState = MatlabMVMConnectionState.DISCONNECTED;
        this._currentRelease = null;
        this._isCurrentlyDebugging = false;
        // Set up notification handlers
        this.own(this._notifier.onNotification(Notifications_1.default.MVMEvalComplete, this._handleEvalResponse.bind(this)), this._notifier.onNotification(Notifications_1.default.MVMFevalComplete, this._handleFevalResponse.bind(this)), this._notifier.onNotification(Notifications_1.default.MVMSetBreakpointComplete, this._handleBreakpointResponse.bind(this)), this._notifier.onNotification(Notifications_1.default.MVMClearBreakpointComplete, this._handleBreakpointResponse.bind(this)), this._notifier.onNotification(Notifications_1.default.MVMStateChange, this._handleMatlabStateChange.bind(this)), this._notifier.onNotification(Notifications_1.default.MVMText, (data) => this.emit(Events.output, data)), this._notifier.onNotification(Notifications_1.default.MVMClc, () => this.emit(Events.clc)), this._notifier.onNotification(Notifications_1.default.MVMPromptChange, (data) => this.emit(Events.promptChange, data.state, data.isIdle)), this._notifier.onNotification(Notifications_1.default.DebuggingStateChange, (isDebugging) => {
            this._isCurrentlyDebugging = isDebugging;
            this.emit(Events.debuggingStateChanged, isDebugging);
        }));
        this._currentReadyPromise = (0, ResolvablePromise_1.createResolvablePromise)();
        this._pendingUserEvals = 0;
    }
    /**
     *
     * @returns a promise that is resolved when MATLAB is connected an available
     */
    getReadyPromise() {
        return __awaiter(this, void 0, void 0, function* () {
            return yield this._currentReadyPromise;
        });
    }
    /**
     *
     * @returns The current state of MATLAB
     */
    getMatlabState() {
        return this._currentState;
    }
    /**
     *
     * @returns The current release of MATLAB
     */
    getMatlabRelease() {
        return this._currentRelease;
    }
    /**
     *
     * @returns The current release of MATLAB
     */
    isDebugging() {
        return this.getMatlabState() !== MatlabMVMConnectionState.DISCONNECTED && this._isCurrentlyDebugging;
    }
    _handleMatlabStateChange(newState) {
        const oldState = this._currentState;
        this._currentState = MatlabMVMConnectionState[newState.state.toUpperCase()];
        this._currentRelease = newState.release;
        if (this._currentState === MatlabMVMConnectionState.DISCONNECTED) {
            this._handleDisconnection();
        }
        this.emit(MVM.Events.stateChanged, oldState, this._currentState);
        if (this._currentState !== MatlabMVMConnectionState.DISCONNECTED) {
            this._pendingUserEvals = 0;
            this._currentReadyPromise.resolve();
        }
    }
    _handleDisconnection() {
        const oldPromise = this._currentReadyPromise;
        this._currentReadyPromise = (0, ResolvablePromise_1.createResolvablePromise)();
        oldPromise.reject();
        const requestMap = this._requestMap;
        this._requestMap = {};
        for (const requestIdToCancel in requestMap) {
            requestMap[requestIdToCancel].promise.reject();
        }
        this._pendingUserEvals = 0;
    }
    /**
     * Evaluate the given command.
     * @param command the command to run
     * @param isUserEval Only user evals contribute to the current busy state
     * @returns a promise that is resolved when the eval completes
     */
    eval(command, isUserEval = true, capabilitiesToRemove) {
        const requestId = this._getNewRequestId();
        const promise = (0, ResolvablePromise_1.createResolvablePromise)();
        this._requestMap[requestId] = {
            promise,
            isUserEval
        };
        if (isUserEval) {
            this._pendingUserEvals++;
        }
        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notifications_1.default.MVMEvalRequest, {
                requestId,
                command,
                isUserEval,
                capabilitiesToRemove
            });
        }, () => {
            // Ignored
        });
        return promise;
    }
    /**
     * Evaluate the given function
     * @param functionName The function to run
     * @param nargout the number of output arguments to request
     * @param args The arguments of the function
     * @returns A promise resolved when the feval completes
     */
    feval(functionName, nargout, args, isUserEval = false, capabilitiesToRemove) {
        const requestId = this._getNewRequestId();
        const promise = (0, ResolvablePromise_1.createResolvablePromise)();
        this._requestMap[requestId] = {
            promise,
            isUserEval: false
        };
        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notifications_1.default.MVMFevalRequest, {
                requestId,
                functionName,
                nargout,
                args,
                isUserEval,
                capabilitiesToRemove
            });
        }, () => {
            // Ignored
        });
        return promise;
    }
    /**
     * Interrupt all pending evaluations
     */
    interrupt() {
        this._notifier.sendNotification(Notifications_1.default.MVMInterruptRequest);
    }
    _handleEvalResponse(message) {
        const obj = this._requestMap[message.requestId];
        if (obj === undefined) {
            return;
        }
        const promise = obj.promise;
        if (this._requestMap[message.requestId].isUserEval) {
            this._pendingUserEvals--;
        }
        promise.resolve();
    }
    _handleFevalResponse(message) {
        const obj = this._requestMap[message.requestId];
        if (obj === undefined) {
            return;
        }
        const promise = obj.promise;
        if (this._requestMap[message.requestId].isUserEval) {
            this._pendingUserEvals--;
        }
        promise.resolve(message.result);
    }
    _getNewRequestId() {
        return Math.random().toString(36).substr(2, 9);
    }
    setBreakpoint(fileName, lineNumber, condition, anonymousIndex) {
        const requestId = this._getNewRequestId();
        const promise = (0, ResolvablePromise_1.createResolvablePromise)();
        this._requestMap[requestId] = {
            promise,
            isUserEval: false
        };
        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notifications_1.default.MVMSetBreakpointRequest, {
                requestId,
                fileName,
                lineNumber,
                condition,
                anonymousIndex
            });
        }, () => {
            // Ignored
        });
        return promise;
    }
    clearBreakpoint(fileName, lineNumber, condition, anonymousIndex) {
        const requestId = this._getNewRequestId();
        const promise = (0, ResolvablePromise_1.createResolvablePromise)();
        this._requestMap[requestId] = {
            promise,
            isUserEval: false
        };
        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notifications_1.default.MVMClearBreakpointRequest, {
                requestId,
                fileName,
                lineNumber,
                condition,
                anonymousIndex
            });
        }, () => {
            // Ignored
        });
        return promise;
    }
    _handleBreakpointResponse(message) {
        const obj = this._requestMap[message.requestId];
        if (obj === undefined) {
            return;
        }
        const promise = obj.promise;
        promise.resolve();
    }
    unpause() {
        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notifications_1.default.MVMUnpauseRequest, {});
        }, () => {
            // Ignored
        });
    }
    dispose() {
        this._currentReadyPromise.reject();
        // Reject all active promises in the `_requestMap`
        const requestIds = Object.keys(this._requestMap);
        for (const requestId of requestIds) {
            const requestObj = this._requestMap[requestId];
            if (requestObj != null) {
                requestObj.promise.reject(new Error('MVM instance disposed'));
            }
        }
        this._requestMap = {};
        super.dispose();
    }
}
exports.MVM = MVM;
MVM.Events = Events;
//# sourceMappingURL=MVM.js.map