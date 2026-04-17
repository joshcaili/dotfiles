"use strict";
// Copyright 2024 The MathWorks, Inc.
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || function (mod) {
    if (mod && mod.__esModule) return mod;
    var result = {};
    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);
    __setModuleDefault(result, mod);
    return result;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const MatlabDebugAdaptor_1 = __importDefault(require("./MatlabDebugAdaptor"));
const NotificationService_1 = __importStar(require("../notifications/NotificationService"));
class MatlabDebugAdaptorServer extends MatlabDebugAdaptor_1.default {
    constructor(mvm, debugServices) {
        super(mvm, debugServices);
        this._notifier = NotificationService_1.default;
        this._notifier.registerNotificationListener(NotificationService_1.Notification.DebugAdaptorRequest, this._handleServerRequest.bind(this));
    }
    _handleDebuggingStateChange() {
        this._notifier.sendNotification(NotificationService_1.Notification.DebuggingStateChange, this._isCurrentlyDebugging);
    }
    _handleServerRequest(packagedRequest) {
        const request = packagedRequest.debugRequest;
        const response = {
            seq: 0,
            type: 'response',
            success: true,
            command: request.command,
            request_seq: request.seq,
            tag: packagedRequest.tag
        };
        this.handleRequest(request, response);
    }
    sendResponse(response) {
        const tag = response.tag;
        delete response.tag;
        const packagedResponse = {
            debugResponse: response,
            tag
        };
        NotificationService_1.default.sendNotification(NotificationService_1.Notification.DebugAdaptorResponse, packagedResponse);
    }
    sendEvent(event) {
        const packagedEvent = {
            debugEvent: event
        };
        NotificationService_1.default.sendNotification(NotificationService_1.Notification.DebugAdaptorEvent, packagedEvent);
    }
}
exports.default = MatlabDebugAdaptorServer;
//# sourceMappingURL=MatlabDebugAdaptorServer.js.map