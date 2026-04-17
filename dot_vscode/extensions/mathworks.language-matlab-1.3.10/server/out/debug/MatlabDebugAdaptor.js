"use strict";
// Copyright 2025 The MathWorks, Inc.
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
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const debug = __importStar(require("@vscode/debugadapter"));
const DebugServices_1 = require("./DebugServices");
const PromiseUtils_1 = require("../utils/PromiseUtils");
const MVM_1 = require("../mvm/impl/MVM");
const node_fs_1 = __importDefault(require("node:fs"));
var BreakpointChangeType;
(function (BreakpointChangeType) {
    BreakpointChangeType[BreakpointChangeType["ADD"] = 0] = "ADD";
    BreakpointChangeType[BreakpointChangeType["REMOVE"] = 1] = "REMOVE";
})(BreakpointChangeType || (BreakpointChangeType = {}));
const mdaLength = function (obj) {
    if (obj instanceof Array) {
        return obj.length;
    }
    else if (obj.mwsize !== undefined) {
        return obj.mwsize[0];
    }
    else {
        return 1;
    }
};
const mdaUnwrap = function (obj, property, index) {
    const handleIndex = (intermediate, index) => {
        if (intermediate instanceof Array) {
            return intermediate[index !== null && index !== void 0 ? index : 0];
        }
        else if (index !== undefined) {
            if (index === 0 && intermediate[index] === undefined) {
                return intermediate;
            }
            else {
                return intermediate[index];
            }
        }
        else {
            return intermediate;
        }
    };
    if (obj.mwdata !== undefined) {
        if (property !== undefined) {
            return handleIndex(obj.mwdata[property], index);
        }
        else {
            return handleIndex(obj.mwdata, index);
        }
    }
    else {
        if (property !== undefined) {
            return handleIndex(obj[property], index);
        }
        else {
            return handleIndex(obj, index);
        }
    }
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const isError = function (value) {
    return typeof (value) === 'object' && (value != null) && 'error' in value;
};
class MatlabDebugAdaptor {
    constructor(mvm, debugServices) {
        this._numberOfStackFrames = -1;
        this._currentMATLABFrame = -1;
        this._followUpStackRequested = false;
        this._ignoreWorkspaceUpdates = false;
        this._breakpointChangeListeners = [];
        this._matlabBreakpoints = [];
        this._canonicalizedPathCache = new Map();
        this._isCurrentlyStopped = false;
        this._isCurrentlyDebugging = false;
        this._hasShownReplWarning = 0;
        this._mvm = mvm;
        this._debugServices = debugServices;
        this._pendingSetBreakpointPromise = undefined;
        this._pendingTemporaryStackChangePromise = undefined;
        this._mvm.on(MVM_1.IMVM.Events.stateChange, (state) => {
            if (state === MVM_1.MatlabState.DISCONNECTED) {
                this._handleDisconnect();
                this._matlabBreakpoints = [];
            }
        });
        this._setupListeners();
    }
    handleRequest(request, response) {
        try {
            if (request.command === 'initialize') {
                void this.initializeRequest(response, request.arguments);
            }
            else if (request.command === 'terminate') {
                void this.terminateRequest(response, request.arguments, request);
            }
            else if (request.command === 'setBreakpoints') {
                void this.setBreakPointsRequest(response, request.arguments, request);
            }
            else if (request.command === 'continue') {
                void this.continueRequest(response, request.arguments, request);
            }
            else if (request.command === 'next') {
                void this.nextRequest(response, request.arguments, request);
            }
            else if (request.command === 'stepIn') {
                void this.stepInRequest(response, request.arguments, request);
            }
            else if (request.command === 'stepOut') {
                void this.stepOutRequest(response, request.arguments, request);
            }
            else if (request.command === 'pause') {
                void this.pauseRequest(response, request.arguments, request);
            }
            else if (request.command === 'stackTrace') {
                void this.stackTraceRequest(response, request.arguments, request);
            }
            else if (request.command === 'scopes') {
                void this.scopesRequest(response, request.arguments, request);
            }
            else if (request.command === 'variables') {
                void this.variablesRequest(response, request.arguments, request);
            }
            else if (request.command === 'source') {
                void this.sourceRequest(response, request.arguments, request);
            }
            else if (request.command === 'threads') {
                void this.threadsRequest(response, request);
            }
            else if (request.command === 'evaluate') {
                void this.evaluateRequest(response, request.arguments, request);
            }
            else if (request.command === 'launch') {
                this.sendResponse(response);
            }
            else if (request.command === 'attach') {
                this.sendResponse(response);
            }
            else if (request.command === 'disconnect') {
                this.sendResponse(response);
            }
            else if (request.command === 'restart') {
                this.sendResponse(response);
            }
            else if (request.command === 'setFunctionBreakpoints') {
                this.sendResponse(response);
            }
            else if (request.command === 'setExceptionBreakpoints') {
                this.sendResponse(response);
            }
            else if (request.command === 'configurationDone') {
                this.sendResponse(response);
            }
            else if (request.command === 'stepBack') {
                this.sendResponse(response);
            }
            else if (request.command === 'reverseContinue') {
                this.sendResponse(response);
            }
            else if (request.command === 'restartFrame') {
                this.sendResponse(response);
            }
            else if (request.command === 'goto') {
                this.sendResponse(response);
            }
            else if (request.command === 'setVariable') {
                this.sendResponse(response);
            }
            else if (request.command === 'setExpression') {
                this.sendResponse(response);
            }
            else if (request.command === 'terminateThreads') {
                this.sendResponse(response);
            }
            else if (request.command === 'stepInTargets') {
                this.sendResponse(response);
            }
            else if (request.command === 'gotoTargets') {
                this.sendResponse(response);
            }
            else if (request.command === 'completions') {
                this.sendResponse(response);
            }
            else if (request.command === 'exceptionInfo') {
                this.sendResponse(response);
            }
            else if (request.command === 'loadedSources') {
                this.sendResponse(response);
            }
            else if (request.command === 'dataBreakpointInfo') {
                this.sendResponse(response);
            }
            else if (request.command === 'setDataBreakpoints') {
                this.sendResponse(response);
            }
            else if (request.command === 'readMemory') {
                this.sendResponse(response);
            }
            else if (request.command === 'writeMemory') {
                this.sendResponse(response);
            }
            else if (request.command === 'disassemble') {
                this.sendResponse(response);
            }
            else if (request.command === 'cancel') {
                this.sendResponse(response);
            }
            else if (request.command === 'breakpointLocations') {
                this.sendResponse(response);
            }
            else if (request.command === 'setInstructionBreakpoints') {
                this.sendResponse(response);
            }
            else {
                this.customRequest(request.command, response, request.arguments, request);
            }
        }
        catch (e) {
            console.log('Error with debug request', e);
        }
    }
    sendResponse(response) {
        throw new Error('Unimplemented method: sendResponse');
    }
    sendEvent(event) {
        throw new Error('Unimplemented method: sendResponse');
    }
    _waitForPendingBreakpointsRequest() {
        return __awaiter(this, void 0, void 0, function* () {
            while (this._pendingSetBreakpointPromise !== undefined) {
                yield this._pendingSetBreakpointPromise;
            }
            this._pendingSetBreakpointPromise = (0, PromiseUtils_1.createResolvablePromise)();
        });
    }
    _waitForPendingStackChanges(createNewPendingChange = true) {
        return __awaiter(this, void 0, void 0, function* () {
            while (this._pendingTemporaryStackChangePromise !== undefined) {
                yield this._pendingTemporaryStackChangePromise;
            }
            this._pendingTemporaryStackChangePromise = undefined;
            if (createNewPendingChange) {
                this._pendingTemporaryStackChangePromise = (0, PromiseUtils_1.createResolvablePromise)();
            }
        });
    }
    _clearPendingBreakpointsRequest() {
        const oldPromise = this._pendingSetBreakpointPromise;
        this._pendingSetBreakpointPromise = undefined;
        oldPromise === null || oldPromise === void 0 ? void 0 : oldPromise.resolve();
    }
    _clearPendingStackChanges() {
        const oldPromise = this._pendingTemporaryStackChangePromise;
        this._pendingTemporaryStackChangePromise = undefined;
        oldPromise === null || oldPromise === void 0 ? void 0 : oldPromise.resolve();
    }
    _setupListeners() {
        this._debugServices.on(DebugServices_1.DebugServices.Events.BreakpointAdded, (breakpoint) => __awaiter(this, void 0, void 0, function* () {
            breakpoint.filePath = this._mapToMFile(breakpoint.filePath, false);
            this._matlabBreakpoints.push(breakpoint);
            this._breakpointChangeListeners.forEach((listener) => {
                listener(BreakpointChangeType.ADD, breakpoint);
            });
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.BreakpointRemoved, (breakpoint) => __awaiter(this, void 0, void 0, function* () {
            breakpoint.filePath = this._mapToMFile(breakpoint.filePath, false);
            this._matlabBreakpoints = this._matlabBreakpoints.filter((existingBreakpoint) => {
                return !existingBreakpoint.equals(breakpoint, true);
            });
            this._breakpointChangeListeners.forEach((listener) => {
                listener(BreakpointChangeType.REMOVE, breakpoint);
            });
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.DBEnter, () => __awaiter(this, void 0, void 0, function* () {
            const oldValue = this._isCurrentlyDebugging;
            this._isCurrentlyDebugging = true;
            if (oldValue !== this._isCurrentlyDebugging) {
                this._handleDebuggingStateChange();
            }
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.DBExit, (isDebuggerStillActive) => __awaiter(this, void 0, void 0, function* () {
            const oldValue = this._isCurrentlyDebugging;
            this._isCurrentlyDebugging = isDebuggerStillActive;
            if (oldValue !== this._isCurrentlyDebugging) {
                this._handleDebuggingStateChange();
            }
            if (isDebuggerStillActive) {
                this.sendEvent(new debug.StoppedEvent('breakpoint', 0));
                return;
            }
            this.sendEvent(new debug.ExitedEvent(0));
            this.sendEvent(new debug.TerminatedEvent(false));
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.DBCont, () => __awaiter(this, void 0, void 0, function* () {
            this._isCurrentlyStopped = false;
            this.sendEvent(new debug.ContinuedEvent(0, true));
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.DBStop, (filename, lineNumber, stack) => __awaiter(this, void 0, void 0, function* () {
            this._isCurrentlyStopped = true;
            const oldValue = this._isCurrentlyDebugging;
            this._isCurrentlyDebugging = true;
            if (oldValue !== this._isCurrentlyDebugging) {
                this._handleDebuggingStateChange();
            }
            this._currentMATLABFrame = stack.length;
            void this._requestStackUpdate();
            this.sendEvent(new debug.StoppedEvent('breakpoint', 0));
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.DBStop, (filename, lineNumber, stack) => __awaiter(this, void 0, void 0, function* () {
            this._isCurrentlyStopped = true;
            const oldValue = this._isCurrentlyDebugging;
            this._isCurrentlyDebugging = true;
            if (oldValue !== this._isCurrentlyDebugging) {
                this._handleDebuggingStateChange();
            }
            this._currentMATLABFrame = stack.length;
            this.sendEvent(new debug.StoppedEvent('breakpoint', 0));
        }));
        this._debugServices.on(DebugServices_1.DebugServices.Events.DBWorkspaceChanged, () => {
            if (!this._ignoreWorkspaceUpdates) {
                void this._requestStackUpdate();
            }
        });
    }
    _handleDebuggingStateChange() {
        // Intentionally unimplemented
    }
    _registerBreakpointChangeListener(listener) {
        this._breakpointChangeListeners.push(listener);
        return {
            remove: () => {
                const index = this._breakpointChangeListeners.indexOf(listener);
                if (index !== -1) {
                    this._breakpointChangeListeners.splice(index, 1);
                }
            }
        };
    }
    initializeRequest(response, args) {
        response.body = {
            // Supported Features
            supportsConfigurationDoneRequest: true,
            supportsConditionalBreakpoints: true,
            supportsEvaluateForHovers: true,
            supportsExceptionOptions: true,
            supportsExceptionInfoRequest: true,
            supportTerminateDebuggee: true,
            supportsTerminateRequest: true,
            supportsCancelRequest: true,
            supportsSingleThreadExecutionRequests: true,
            supportsSteppingGranularity: true,
            // Unsupported Features
            supportsHitConditionalBreakpoints: false,
            supportsFunctionBreakpoints: false,
            supportsStepBack: false,
            supportsSetVariable: false,
            supportsRestartFrame: false,
            supportsGotoTargetsRequest: false,
            supportsStepInTargetsRequest: false,
            supportsCompletionsRequest: false,
            supportsModulesRequest: false,
            supportsRestartRequest: true,
            supportsValueFormattingOptions: false,
            supportSuspendDebuggee: false,
            supportsDelayedStackTraceLoading: false,
            supportsLoadedSourcesRequest: false,
            supportsLogPoints: false,
            supportsTerminateThreadsRequest: false,
            supportsSetExpression: false,
            supportsDataBreakpoints: false,
            supportsReadMemoryRequest: false,
            supportsWriteMemoryRequest: false,
            supportsDisassembleRequest: false,
            supportsBreakpointLocationsRequest: false,
            supportsClipboardContext: false,
            supportsInstructionBreakpoints: false,
            supportsExceptionFilterOptions: false
        };
        this.sendResponse(response);
        this.sendEvent(new debug.InitializedEvent());
        if (this._isCurrentlyStopped) {
            this.sendEvent(new debug.StoppedEvent('breakpoint', 0));
        }
    }
    disconnectRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            void this._handleClientDisconnectRequest(response);
        });
    }
    terminateRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            void this._handleClientDisconnectRequest(response);
        });
    }
    _handleClientDisconnectRequest(response) {
        return __awaiter(this, void 0, void 0, function* () {
            if (!this._isCurrentlyStopped) {
                this._mvm.interrupt();
            }
            try {
                yield this._mvm.eval("if system_dependent('IsDebugMode')==1, dbquit all; end");
            }
            catch (e) { }
            this.sendResponse(response);
            this._cleanup();
            this.sendEvent(new debug.ExitedEvent(0));
            this.sendEvent(new debug.TerminatedEvent(false));
        });
    }
    setBreakPointsRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            const source = args.source;
            if (source.path === undefined) {
                this.sendResponse(response);
                return;
            }
            try {
                yield this._waitForPendingBreakpointsRequest();
            }
            catch (e) {
                return;
            }
            const canonicalizedPath = yield this._getCanonicalPath(source.path);
            const pathToSetOrClear = this._mapToPFile(canonicalizedPath, true);
            const newBreakpoints = (args.breakpoints != null)
                ? args.breakpoints.map((breakpoint) => {
                    return new DebugServices_1.BreakpointInfo(canonicalizedPath, breakpoint.line, breakpoint.condition, 0);
                })
                : [];
            const matlabBreakpointsForFile = this._matlabBreakpoints.filter((breakpoint) => {
                return breakpoint.filePath === canonicalizedPath;
            });
            const breakpointsToAdd = newBreakpoints.map((newBreakpoint) => {
                if (matlabBreakpointsForFile.some((matlabBreakpoint) => {
                    return newBreakpoint.equals(matlabBreakpoint, false);
                })) {
                    return {
                        preexisting: true,
                        info: newBreakpoint
                    };
                }
                else {
                    return {
                        preexisting: false,
                        info: newBreakpoint
                    };
                }
            });
            const breakpointsToRemove = matlabBreakpointsForFile.filter((matlabBreakpoint) => {
                return !newBreakpoints.some((newBreakpoint) => {
                    return newBreakpoint.equals(matlabBreakpoint, true);
                });
            });
            // Remove all breakpoints that are now gone.
            const breakpointsRemovalPromises = [];
            breakpointsToRemove.forEach((breakpoint) => {
                breakpointsRemovalPromises.push(this._mvm.clearBreakpoint(pathToSetOrClear, breakpoint.lineNumber));
            });
            yield Promise.all(breakpointsRemovalPromises);
            response.body = {
                breakpoints: []
            };
            for (const newBreakpoint of breakpointsToAdd) {
                // Pre-existing breakpoints are not sent to the server.
                if (newBreakpoint.preexisting) {
                    const breakpoint = new debug.Breakpoint(true, newBreakpoint.info.lineNumber, undefined, source);
                    response.body.breakpoints.push(breakpoint);
                    continue;
                }
                let matlabBreakpointInfos = [];
                const listener = this._registerBreakpointChangeListener((changeType, bpInfo) => {
                    if (changeType === BreakpointChangeType.ADD && bpInfo.filePath === pathToSetOrClear) {
                        matlabBreakpointInfos.push(bpInfo);
                    }
                });
                yield this._mvm.setBreakpoint(pathToSetOrClear, newBreakpoint.info.lineNumber, newBreakpoint.info.condition);
                listener.remove();
                if (matlabBreakpointInfos.length === 0) {
                    matlabBreakpointInfos.push(new DebugServices_1.BreakpointInfo(canonicalizedPath, newBreakpoint.info.lineNumber, undefined, 0));
                }
                else if (matlabBreakpointInfos.length > 1) {
                    matlabBreakpointInfos = [matlabBreakpointInfos[0]];
                }
                const matlabBP = matlabBreakpointInfos[0];
                const breakpoint = new debug.Breakpoint(true, matlabBP.lineNumber, undefined, source);
                response.body.breakpoints.push(breakpoint);
            }
            this.sendResponse(response);
            this._clearPendingBreakpointsRequest();
        });
    }
    _mapToPFile(filePath, checkIfExists) {
        // If this is an m-file then convert to p-file and check existence
        if (filePath.endsWith('.m')) {
            const pFile = filePath.substring(0, filePath.length - 1) + 'p';
            if (!checkIfExists || node_fs_1.default.existsSync(pFile)) {
                return pFile;
            }
            else {
                return filePath;
            }
        }
        // Not an m file so p-code not supported
        return filePath;
    }
    _mapToMFile(filePath, checkIfExists) {
        // If this is an p-file then convert to m-file and check existence
        if (filePath.endsWith('.p')) {
            const mFile = filePath.substring(0, filePath.length - 1) + 'm';
            if (!checkIfExists || node_fs_1.default.existsSync(mFile)) {
                return mFile;
            }
            else {
                return filePath;
            }
        }
        // Not an m file so p-code not supported
        return filePath;
    }
    continueRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                yield this._mvm.eval("if system_dependent('IsDebugMode')==1, dbcont; end");
            }
            catch (e) { }
            this.sendResponse(response);
        });
    }
    nextRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                yield this._mvm.eval("if system_dependent('IsDebugMode')==1, dbstep; end");
            }
            catch (e) { }
            this.sendResponse(response);
        });
    }
    stepInRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                yield this._mvm.eval("if system_dependent('IsDebugMode')==1, dbstep in; end");
            }
            catch (e) { }
            this.sendResponse(response);
        });
    }
    stepOutRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            try {
                yield this._mvm.eval("if system_dependent('IsDebugMode')==1, dbstep out; end");
            }
            catch (e) { }
            this.sendResponse(response);
        });
    }
    sourceRequest(response, args, request) {
        this.sendResponse(response);
    }
    threadsRequest(response, request) {
        response.body = {
            threads: [
                new debug.Thread(0, 'MATLAB')
            ]
        };
        this.sendResponse(response);
    }
    stackTraceRequest(response, args, request) {
        return __awaiter(this, void 0, void 0, function* () {
            response.body = { stackFrames: [], totalFrames: 0 };
            this._numberOfStackFrames = 0;
            let stackResponse;
            try {
                stackResponse = yield this._mvm.feval('dbstack', 1, ['-completenames']);
            }
            catch (e) {
                return;
            }
            const transformStack = (stack) => {
                var _a;
                if (((_a = stack[0]) === null || _a === void 0 ? void 0 : _a.mwtype) !== undefined) {
                    stack = stack[0];
                    const size = stack.mwsize[0];
                    const transformedStack = [];
                    for (let i = 0; i < size; i++) {
                        transformedStack.push({ name: stack.mwdata.name[i], file: stack.mwdata.file[i], line: stack.mwdata.line[i] });
                    }
                    stack = transformedStack;
                }
                const numberOfStackFrames = stack.length;
                return stack.map((stackFrame, i) => {
                    const fileName = this._mapToMFile(stackFrame.file, true);
                    return new debug.StackFrame(numberOfStackFrames - i + 1, stackFrame.name, new debug.Source(stackFrame.name, fileName), Math.abs(stackFrame.line), 1);
                });
            };
            const stack = transformStack(stackResponse.result);
            const baseFrame = new debug.StackFrame(1, 'Base');
            baseFrame.presentationHint = 'label';
            stack.push(baseFrame);
            response.body = { stackFrames: stack, totalFrames: stack.length };
            this._numberOfStackFrames = stack.length;
            this.sendResponse(response);
        });
    }
    scopesRequest(response, args, request) {
        const scope = {
            name: 'Locals',
            variablesReference: args.frameId,
            expensive: false,
            presentationHint: 'locals'
        };
        response.body = {
            scopes: [
                scope
            ]
        };
        this.sendResponse(response);
    }
    variablesRequest(response, args, request) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            response.body = { variables: [] };
            let stackChanger;
            try {
                stackChanger = yield this._moveToFrame(args.variablesReference);
            }
            catch (e) {
                this.sendResponse(response);
                return;
            }
            const maybeVariableResult = yield this._mvm.feval('matlab.internal.datatoolsservices.getWorkspaceDisplay', 1, ['caller']);
            if (stackChanger != null) {
                try {
                    void stackChanger.revert();
                }
                catch (e) {
                    this.sendResponse(response);
                    return;
                }
            }
            if (isError(maybeVariableResult)) {
                this.sendResponse(response);
                return;
            }
            const variableResult = maybeVariableResult.result[0];
            const numberOfVariables = mdaLength(variableResult);
            const unwrap = (struct, field, index) => mdaUnwrap(mdaUnwrap(struct, field, index));
            for (let i = 0; i < numberOfVariables; i++) {
                const name = unwrap(variableResult, 'Name', i);
                const type = unwrap(variableResult, 'Class', i);
                const size = unwrap(variableResult, 'Size', i);
                const value = unwrap(variableResult, 'Value', i);
                // eslint-disable-next-line  @typescript-eslint/no-unused-vars
                const isSummary = unwrap(variableResult, 'IsSummary', i);
                const combinedType = type === 'double' ? `${size}` : `${size} ${type}`;
                const variable = {
                    name,
                    value,
                    type: combinedType,
                    presentationHint: {
                        kind: 'data',
                        attributes: [],
                        visibility: 'public',
                        lazy: false
                    },
                    evaluateName: undefined,
                    variablesReference: 0
                };
                (_b = (_a = variable === null || variable === void 0 ? void 0 : variable.presentationHint) === null || _a === void 0 ? void 0 : _a.attributes) === null || _b === void 0 ? void 0 : _b.push('readOnly');
                response.body.variables.push(variable);
            }
            this.sendResponse(response);
        });
    }
    evaluateRequest(response, args, request) {
        var _a, _b;
        return __awaiter(this, void 0, void 0, function* () {
            let stackChanger;
            try {
                stackChanger = yield this._moveToFrame(args.frameId);
            }
            catch (e) {
                this.sendResponse(response);
                return;
            }
            let maybeResult;
            const oldHotlinks = yield this._mvm.feval('feature', 1, ['HotLinks']);
            if (args.context === 'repl') {
                maybeResult = yield this._mvm.feval('evalc', 1, ['try, feature(\'HotLinks\', 0); ' + args.expression + ', catch exceptionObj; try; showReport(exceptionObj), end; clear exceptionObj; end']);
                if (this._hasShownReplWarning < 3) {
                    this.sendEvent(new debug.OutputEvent('For best results, evaluate expressions in the MATLAB Terminal.', 'console'));
                    this._hasShownReplWarning++;
                }
            }
            else if (args.context === 'watch') {
                maybeResult = yield this._mvm.feval('evalc', 1, ['try, disp(' + args.expression + "), catch, disp('Error evaluating expression'); end"]);
            }
            else {
                maybeResult = yield this._mvm.feval('evalc', 1, ["try, datatipinfo('" + args.expression + "'), catch, disp('Error evaluating expression'); end"]);
            }
            yield this._mvm.feval('feature', 0, ['HotLinks', ((_b = (_a = oldHotlinks === null || oldHotlinks === void 0 ? void 0 : oldHotlinks.result) === null || _a === void 0 ? void 0 : _a[0]) !== null && _b !== void 0 ? _b : true)]);
            if (stackChanger !== null) {
                try {
                    void stackChanger.revert();
                }
                catch (e) {
                    this.sendResponse(response);
                    return;
                }
            }
            if (isError(maybeResult)) {
                this.sendResponse(response);
                return;
            }
            let result = maybeResult.result[0];
            // eslint-disable-next-line no-control-regex
            result = result.replace(/(\[|\]|\{|\})\x08/g, '');
            result = result.trim();
            if (result === '') {
                this.sendResponse(response);
                return;
            }
            response.body = {
                result,
                variablesReference: 0
            };
            response.body.type = 'string';
            response.body.presentationHint = {
                kind: 'data',
                attributes: ['rawString']
            };
            this.sendResponse(response);
        });
    }
    pauseRequest(response, args, request) {
        this.sendResponse(response);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    customRequest(command, response, args, request) {
        if (command === 'cacheFilePath') {
            this._getCanonicalPath(args.fileName).then(() => { }, () => { });
        }
        else if (command === 'StackChange') {
            void this._requestStackChange(args.frame);
        }
        this.sendResponse(response);
    }
    _cleanup() {
        var _a, _b, _c;
        this._numberOfStackFrames = -1;
        (_a = this._pendingStackPromise) === null || _a === void 0 ? void 0 : _a.reject();
        this._pendingStackPromise = undefined;
        this._followUpStackRequested = false;
        (_b = this._pendingSetBreakpointPromise) === null || _b === void 0 ? void 0 : _b.reject();
        this._pendingSetBreakpointPromise = undefined;
        (_c = this._pendingTemporaryStackChangePromise) === null || _c === void 0 ? void 0 : _c.reject();
        this._pendingTemporaryStackChangePromise = undefined;
        this._breakpointChangeListeners = [];
    }
    _handleDisconnect() {
        this._cleanup();
        this.sendEvent(new debug.ExitedEvent(0));
        this.sendEvent(new debug.TerminatedEvent(false));
    }
    _moveToFrame(frameId) {
        return __awaiter(this, void 0, void 0, function* () {
            if (frameId === undefined) {
                return null;
            }
            try {
                yield this._waitForPendingStackChanges();
            }
            catch (e) {
                return null;
            }
            try {
                yield this._waitForStack();
            }
            catch (e) {
                return null;
            }
            const dbAmount = (this._numberOfStackFrames - this._currentMATLABFrame + 1) - frameId;
            if (dbAmount !== 0) {
                try {
                    if (dbAmount > 0) {
                        yield this._mvm.feval('dbup', 0, [dbAmount]);
                    }
                    else {
                        yield this._mvm.feval('dbdown', 0, [-dbAmount]);
                    }
                }
                catch (e) {
                    this._clearPendingStackChanges();
                    throw e;
                }
            }
            return {
                revert: () => __awaiter(this, void 0, void 0, function* () {
                    try {
                        yield this._waitForStack();
                    }
                    catch (e) {
                        return;
                    }
                    const dbAmount = (this._numberOfStackFrames - this._currentMATLABFrame + 1) - frameId;
                    if (dbAmount !== 0) {
                        try {
                            if (dbAmount > 0) {
                                yield this._mvm.feval('dbdown', 0, [dbAmount]);
                            }
                            else {
                                yield this._mvm.feval('dbup', 0, [-dbAmount]);
                            }
                        }
                        catch (e) {
                            this._clearPendingStackChanges();
                            return;
                        }
                    }
                    this._clearPendingStackChanges();
                })
            };
        });
    }
    _requestStackChange(frameId) {
        return __awaiter(this, void 0, void 0, function* () {
            if (frameId === undefined) {
                return;
            }
            try {
                yield this._waitForPendingStackChanges();
            }
            catch (e) {
                return;
            }
            try {
                yield this._waitForStack();
            }
            catch (e) {
                return;
            }
            const dbAmount = (this._numberOfStackFrames - this._currentMATLABFrame + 1) - frameId;
            if (dbAmount !== 0) {
                try {
                    if (dbAmount > 0) {
                        yield this._mvm.feval('dbup', 0, [dbAmount]);
                    }
                    else {
                        yield this._mvm.feval('dbdown', 0, [-dbAmount]);
                    }
                }
                catch (e) {
                }
            }
            this._clearPendingStackChanges();
        });
    }
    _waitForStack() {
        return __awaiter(this, void 0, void 0, function* () {
            if (this._pendingStackPromise != null) {
                yield this._pendingStackPromise;
            }
        });
    }
    _requestStackUpdate() {
        if (this._pendingStackPromise != null) {
            this._followUpStackRequested = true;
            return this._pendingStackPromise;
        }
        this._pendingStackPromise = (0, PromiseUtils_1.createResolvablePromise)();
        const requestStackHelper = () => {
            this._mvm.feval('dbstack', 2, []).then((maybeResult) => {
                var _a;
                if (isError(maybeResult)) {
                    console.error(maybeResult.error);
                    return;
                }
                const result = maybeResult.result;
                this._currentMATLABFrame = result[1];
                if (this._followUpStackRequested) {
                    this._followUpStackRequested = false;
                    requestStackHelper();
                }
                else {
                    (_a = this._pendingStackPromise) === null || _a === void 0 ? void 0 : _a.resolve();
                    this._pendingStackPromise = undefined;
                }
            }, (err) => {
                console.error(err);
            });
        };
        requestStackHelper();
        return this._pendingStackPromise;
    }
    _getCanonicalPath(path) {
        return __awaiter(this, void 0, void 0, function* () {
            let cachePromise = this._canonicalizedPathCache.get(path);
            if (cachePromise === undefined) {
                cachePromise = (0, PromiseUtils_1.createResolvablePromise)();
                this._canonicalizedPathCache.set(path, cachePromise);
                let canonicalizeResult;
                try {
                    canonicalizeResult = yield this._mvm.feval('builtin', 1, ['_canonicalizepath', path]);
                }
                catch (e) {
                    cachePromise.reject();
                    this._canonicalizedPathCache.delete(path);
                    return yield cachePromise;
                }
                if (isError(canonicalizeResult)) {
                    cachePromise.reject();
                    this._canonicalizedPathCache.delete(path);
                    return yield cachePromise;
                }
                const resultPath = canonicalizeResult.result[0];
                cachePromise.resolve(resultPath);
                return resultPath;
            }
            else {
                return yield cachePromise;
            }
        });
    }
}
exports.default = MatlabDebugAdaptor;
MatlabDebugAdaptor._nextId = 1;
//# sourceMappingURL=MatlabDebugAdaptor.js.map