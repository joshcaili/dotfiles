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
const CommandWindow_1 = require("./CommandWindow");
const Notifications_1 = require("../notifications/Notifications");
const BaseService_1 = require("../services/BaseService");
const ResolvablePromise_1 = require("../utils/ResolvablePromise");
/**
 * Manages the MATLAB VS Code terminal ensuring that only a single one is open at a time
 */
class TerminalService extends BaseService_1.default {
    constructor(_client, mvm) {
        super();
        this._client = _client;
        this._commandWindow = new CommandWindow_1.default(mvm, _client);
        this._terminalOptions = {
            name: 'MATLAB',
            pty: this._commandWindow,
            isTransient: true
        };
        // Set up listeners
        this.own(vscode.window.onDidOpenTerminal(this._handleTerminalOpened.bind(this)), vscode.window.onDidCloseTerminal(this._handleTerminalClosed.bind(this)), vscode.window.onDidChangeActiveTerminal(this._handleActiveTerminalChanged.bind(this)));
        // Register terminal profile provider
        this.own(vscode.window.registerTerminalProfileProvider('matlab.terminal-profile', new MatlabTerminalProvider(this, this._terminalOptions)));
        // Required to ensure that Ctrl+C keybinding is handled by vscode and not the terminal itself
        const terminalConfiguration = vscode.workspace.getConfiguration('terminal.integrated');
        const commandsToNotSendToTerminal = terminalConfiguration.get('commandsToSkipShell');
        if ((commandsToNotSendToTerminal != null) && !commandsToNotSendToTerminal.includes('matlab.interrupt')) {
            commandsToNotSendToTerminal.push('matlab.interrupt');
            void terminalConfiguration.update('commandsToSkipShell', commandsToNotSendToTerminal, true);
        }
    }
    /**
     * Opens or brings the MATLAB termianl to the front.
     * @returns resolves when the terminal is visible
     */
    openTerminalOrBringToFront() {
        return __awaiter(this, void 0, void 0, function* () {
            this._client.sendNotification(Notifications_1.default.MatlabRequestInstance);
            if (this._currentMatlabTerminal != null) {
                this._currentMatlabTerminal.show();
            }
            else {
                vscode.window.createTerminal(this._terminalOptions);
                this._terminalCreationPromise = (0, ResolvablePromise_1.createResolvablePromise)();
                try {
                    yield this._terminalCreationPromise;
                }
                finally {
                    // No special handling required for rejected promise
                    this._terminalCreationPromise = undefined;
                }
            }
        });
    }
    /**
     * Close the current MATLAB terminal
     */
    closeTerminal() {
        var _a, _b;
        (_a = this._currentMatlabTerminal) === null || _a === void 0 ? void 0 : _a.dispose();
        this._currentMatlabTerminal = undefined;
        (_b = this._terminalCreationPromise) === null || _b === void 0 ? void 0 : _b.reject('Rejecting promise - closing terminal');
        this._terminalCreationPromise = undefined;
    }
    /**
     * @returns The command window
     */
    getCommandWindow() {
        return this._commandWindow;
    }
    _handleTerminalOpened(terminal) {
        if (terminal.creationOptions.name === 'MATLAB') {
            this._currentMatlabTerminal = terminal;
            this._client.sendNotification(Notifications_1.default.MatlabRequestInstance);
            this._currentMatlabTerminal.show();
            this._timeout = setTimeout(() => {
                if (this._terminalCreationPromise != null) {
                    this._terminalCreationPromise.resolve();
                }
                this._timeout = undefined;
            }, 100);
        }
    }
    _handleTerminalClosed(terminal) {
        if (terminal === this._currentMatlabTerminal) {
            this._currentMatlabTerminal = undefined;
        }
    }
    _handleActiveTerminalChanged(terminal) {
        if ((this._currentMatlabTerminal != null) && terminal === this._currentMatlabTerminal) {
            void vscode.commands.executeCommand('setContext', 'matlab.isActiveTerminal', true);
        }
        else {
            void vscode.commands.executeCommand('setContext', 'matlab.isActiveTerminal', false);
        }
    }
    dispose() {
        clearTimeout(this._timeout);
        this._timeout = undefined;
        this._commandWindow.dispose();
        this.closeTerminal();
        super.dispose();
    }
}
exports.default = TerminalService;
/**
 * Provides a VS Code terminal window backed by the command window.
 */
class MatlabTerminalProvider {
    constructor(terminalService, terminalOptions) {
        this._terminalService = terminalService;
        this._terminalOptions = terminalOptions;
    }
    provideTerminalProfile(token) {
        this._terminalService.closeTerminal();
        return new vscode.TerminalProfile(this._terminalOptions);
    }
}
//# sourceMappingURL=TerminalService.js.map