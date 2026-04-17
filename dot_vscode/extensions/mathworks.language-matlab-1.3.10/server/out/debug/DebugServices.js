"use strict";
// Copyright 2024-2025 The MathWorks, Inc.
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DebugServices = exports.GlobalBreakpointInfo = exports.GlobalBreakpointType = exports.BreakpointInfo = void 0;
const events_1 = __importDefault(require("events"));
class BreakpointInfo {
    constructor(filePath, lineNumber, condition, anonymousFunctionIndex) {
        this.filePath = filePath;
        this.lineNumber = lineNumber;
        this.condition = condition === '' ? undefined : condition;
        this.anonymousFunctionIndex = 0;
        this.enabled = condition === undefined || !(condition === 'false' || /$false && \(.*\)^/.test(condition));
    }
    equals(other, ignoreCondition) {
        const result = other.filePath === this.filePath && other.lineNumber === this.lineNumber && other.anonymousFunctionIndex === this.anonymousFunctionIndex;
        if (!result || ignoreCondition) {
            return result;
        }
        else {
            return this.condition === other.condition;
        }
    }
}
exports.BreakpointInfo = BreakpointInfo;
var GlobalBreakpointType;
(function (GlobalBreakpointType) {
    GlobalBreakpointType["ERROR"] = "ERROR";
    GlobalBreakpointType["CAUGHT_ERROR"] = "CAUGHT_ERROR";
    GlobalBreakpointType["WARNING"] = "WARNING";
    GlobalBreakpointType["NAN_INF"] = "NAN_INF";
})(GlobalBreakpointType = exports.GlobalBreakpointType || (exports.GlobalBreakpointType = {}));
class GlobalBreakpointInfo {
    constructor(type, identifiers) {
        this.type = type;
        this.identifiers = identifiers;
    }
}
exports.GlobalBreakpointInfo = GlobalBreakpointInfo;
GlobalBreakpointInfo.TypeMap = {
    0: GlobalBreakpointType.ERROR,
    1: GlobalBreakpointType.CAUGHT_ERROR,
    2: GlobalBreakpointType.WARNING,
    3: GlobalBreakpointType.NAN_INF,
    error: GlobalBreakpointType.ERROR,
    'caught error': GlobalBreakpointType.CAUGHT_ERROR,
    warning: GlobalBreakpointType.WARNING,
    naninf: GlobalBreakpointType.NAN_INF,
    [GlobalBreakpointType.ERROR]: GlobalBreakpointType.ERROR,
    [GlobalBreakpointType.CAUGHT_ERROR]: GlobalBreakpointType.CAUGHT_ERROR,
    [GlobalBreakpointType.WARNING]: GlobalBreakpointType.WARNING,
    [GlobalBreakpointType.NAN_INF]: GlobalBreakpointType.NAN_INF
};
var Events;
(function (Events) {
    Events["DBEnter"] = "DBEnter";
    Events["DBStop"] = "DBStop";
    Events["DBExit"] = "DBExit";
    Events["DBCont"] = "DBCont";
    Events["DBWorkspaceChanged"] = "DBWorkspaceChanged";
    Events["BreakpointAdded"] = "BreakpointAdded";
    Events["BreakpointRemoved"] = "BreakpointRemoved";
    Events["BreakpointsCleared"] = "BreakpointsCleared";
    Events["GlobalBreakpointAdded"] = "GlobalBreakpointAdded";
    Events["GlobalBreakpointRemoved"] = "GlobalBreakpointRemoved";
})(Events || (Events = {}));
class DebugServices extends events_1.default {
    constructor(mvm) {
        super();
        this._mvm = mvm;
        this._setupListeners();
    }
    _setupListeners() {
        this._mvm.on('EnterDebuggerEvent', this._handleEnterEvent.bind(this));
        this._mvm.on('EnterDebuggerWithWarningEvent', this._handleEnterEvent.bind(this));
        this._mvm.on('ExitDebuggerEvent', this._handleExitEvent.bind(this));
        this._mvm.on('ContinueExecutionEvent', (data) => {
            this.emit(DebugServices.Events.DBCont);
        });
        this._mvm.on('ChangeCurrentWorkspaceEvent', (data) => {
            this.emit(DebugServices.Events.DBWorkspaceChanged);
        });
        this._mvm.on('AddLineNumberBreakpointEvent', (data) => {
            this.emit(DebugServices.Events.BreakpointAdded, new BreakpointInfo(data.Filespec, data.LineNumber, data.Condition, data.whichAnonymousFunctionOnCurrentLine));
        });
        this._mvm.on('DeleteLineNumberBreakpointEvent', (data) => {
            this.emit(DebugServices.Events.BreakpointRemoved, new BreakpointInfo(data.Filespec, data.LineNumber, data.Condition, data.whichAnonymousFunctionOnCurrentLine));
        });
        this._mvm.on('DeleteAllBreakpointsEvent', () => {
            this.emit(DebugServices.Events.BreakpointsCleared);
        });
        this._mvm.on('AddProgramWideBreakpointEvent', (data) => {
            this.emit(DebugServices.Events.GlobalBreakpointAdded, new GlobalBreakpointInfo(GlobalBreakpointInfo.TypeMap[data.programWideTag], data.messageIdentifier === 'all' ? [] : [data.messageIdentifier]));
        });
        this._mvm.on('DeleteProgramWideBreakpointEvent', (data) => {
            this.emit(DebugServices.Events.GlobalBreakpointRemoved, new GlobalBreakpointInfo(GlobalBreakpointInfo.TypeMap[data.programWideTag], data.messageIdentifier === 'all' ? [] : [data.messageIdentifier]));
        });
    }
    _isSessionLevelEvent(eventData) {
        if (this._mvm.getMatlabRelease() === 'R2021b') {
            return eventData.DebugNestLevel >= 3;
        }
        else {
            return eventData.DebugNestLevel === 2;
        }
    }
    _handleEnterEvent(data) {
        var _a;
        if (this._isSessionLevelEvent(data)) {
            this.emit(DebugServices.Events.DBEnter);
        }
        else {
            const filepath = data.Filespec;
            const lineNumber = data.IsAtEndOfFunction ? -data.LineNumber : data.LineNumber;
            this.emit(DebugServices.Events.DBStop, filepath, lineNumber, (_a = data.Stack) !== null && _a !== void 0 ? _a : []);
        }
    }
    _handleExitEvent(data) {
        if (this._isSessionLevelEvent(data)) {
            this.emit(DebugServices.Events.DBExit, data.IsDebuggerActive);
        }
    }
}
exports.DebugServices = DebugServices;
DebugServices.Events = Events;
//# sourceMappingURL=DebugServices.js.map