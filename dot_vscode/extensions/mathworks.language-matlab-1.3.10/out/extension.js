"use strict";
// Copyright 2022-2026 The MathWorks, Inc.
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
exports.extension = exports.CONNECTION_STATUS_LABELS = void 0;
exports.activate = activate;
exports.deactivate = deactivate;
const path = require("path");
const vscode = require("vscode");
const node_1 = require("vscode-languageclient/node");
const ExecutionCommandProvider_1 = require("./commandwindow/ExecutionCommandProvider");
const MultiClientNotifier_1 = require("./commandwindow/MultiClientNotifier");
const MVM_1 = require("./commandwindow/MVM");
const TerminalService_1 = require("./commandwindow/TerminalService");
const MatlabDebugger_1 = require("./debug/MatlabDebugger");
const NotificationConstants_1 = require("./notifications/NotificationConstants");
const Notifications_1 = require("./notifications/Notifications");
const DefaultEditorService_1 = require("./services/defaultEditor/DefaultEditorService");
const DeprecationPopupService_1 = require("./services/deprecation/DeprecationPopupService");
const SectionModel_1 = require("./services/sections/model/SectionModel");
const SectionStylingService_1 = require("./services/sections/view/SectionStylingService");
const TelemetryLogger_1 = require("./services/telemetry/TelemetryLogger");
const LicensingUtils = require("./utils/LicensingUtils");
const BaseService_1 = require("./services/BaseService");
const CONNECTION_STATUS_COMMAND = 'matlab.changeMatlabConnection';
const OPEN_SETTINGS_COMMAND = 'workbench.action.openSettings';
const MATLAB_INSTALL_PATH_SETTING = 'MATLAB.installPath';
exports.CONNECTION_STATUS_LABELS = {
    CONNECTED: 'MATLAB: Connected',
    NOT_CONNECTED: 'MATLAB: Not Connected',
    CONNECTING: 'MATLAB: Establishing Connection'
};
exports.extension = null;
function activate(context) {
    return __awaiter(this, void 0, void 0, function* () {
        exports.extension = new MatlabExtension(context);
        yield exports.extension.start();
    });
}
function deactivate() {
    return __awaiter(this, void 0, void 0, function* () {
        yield (exports.extension === null || exports.extension === void 0 ? void 0 : exports.extension.dispose());
        exports.extension = null;
    });
}
/**
 * Class defining the logic for the MATLAB extension for VS Code
 */
class MatlabExtension extends BaseService_1.default {
    constructor(context) {
        super();
        this.client = this.setupLanguageServer(context);
        // =============== Initialize Services =============== //
        // Initialize Telemetry Logger
        this.telemetryLogger = new TelemetryLogger_1.default(context.extension.packageJSON.version);
        this.telemetryLogger.logEvent({
            eventKey: 'ML_VS_CODE_ENVIRONMENT',
            data: {
                machine_hash: vscode.env.machineId,
                locale: vscode.env.language,
                os_platform: process.platform,
                vs_code_version: vscode.version
            }
        });
        // Initialize MVM, Terminal, and Debugger
        const multiclientNotifier = new MultiClientNotifier_1.default(this.client);
        this.mvm = new MVM_1.MVM(multiclientNotifier);
        this.terminalService = new TerminalService_1.default(multiclientNotifier, this.mvm);
        this.executionCommandProvider = new ExecutionCommandProvider_1.default(this.mvm, this.terminalService, this.telemetryLogger);
        this.matlabDebugger = new MatlabDebugger_1.default(this.mvm, multiclientNotifier, this.telemetryLogger, this.terminalService);
        // Initialize Deprecation Popup Service
        const deprecationPopupService = new DeprecationPopupService_1.default(context, this.client);
        // Initialize Default Editor Service
        const defaultEditorService = new DefaultEditorService_1.default(this.client, this.mvm);
        // Initialize Section Model & Styling
        this.sectionModel = new SectionModel_1.SectionModel(this.client);
        const sectionStylingService = new SectionStylingService_1.default(this.sectionModel);
        // Add all disposable services to context subscriptions
        this.own(this.telemetryLogger, multiclientNotifier, this.mvm, this.terminalService, this.executionCommandProvider, this.matlabDebugger, deprecationPopupService, defaultEditorService, this.sectionModel, sectionStylingService);
        // =============== Setup UI Affordances =============== //
        // Set up MATLAB connection status bar indicator
        this.connectionStatusNotification = vscode.window.createStatusBarItem();
        this.connectionStatusNotification.text = exports.CONNECTION_STATUS_LABELS.NOT_CONNECTED;
        this.connectionStatusNotification.command = CONNECTION_STATUS_COMMAND;
        this.connectionStatusNotification.show();
        this.own(this.connectionStatusNotification);
        // =============== Setup VS Code Commands =============== //
        this.own(vscode.commands.registerCommand(CONNECTION_STATUS_COMMAND, () => this.handleChangeMatlabConnection()), vscode.commands.registerCommand('matlab.runFile', () => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleRunFile(); })), vscode.commands.registerCommand('matlab.runSection', () => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleRunSection(this.sectionModel); })), vscode.commands.registerCommand('matlab.runSelection', () => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleRunSelection(); })), vscode.commands.registerCommand('matlab.interrupt', () => this.executionCommandProvider.handleInterrupt()), vscode.commands.registerCommand('matlab.openCommandWindow', () => __awaiter(this, void 0, void 0, function* () { return yield this.terminalService.openTerminalOrBringToFront(); })), vscode.commands.registerCommand('matlab.addFolderToPath', (uri) => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleAddFolderToPath(uri); })), vscode.commands.registerCommand('matlab.addFolderAndSubfoldersToPath', (uri) => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleAddFolderAndSubfoldersToPath(uri); })), vscode.commands.registerCommand('matlab.changeDirectory', (uri) => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleChangeDirectory(uri); })), vscode.commands.registerCommand('matlab.openFile', (uri) => __awaiter(this, void 0, void 0, function* () { return yield this.executionCommandProvider.handleOpenFile(uri); })), vscode.commands.registerCommand('matlab.showLanguageServerOutput', () => this.client.outputChannel.show()));
        // =============== Setup Licensing & Sign-on =============== //
        // Register a custom command which allows the user enable / disable Sign In options.
        // Using this custom command would be an alternative approach to going to enabling the setting.
        this.own(vscode.commands.registerCommand('matlab.enableSignIn', () => __awaiter(this, void 0, void 0, function* () { return yield handleEnableSignIn(); })));
        // Setup listeners only if licensing workflows are enabled.
        // Any further changes to the configuration settings will be handled by configChangeListener.
        if (LicensingUtils.isSignInSettingEnabled()) {
            LicensingUtils.setupLicensingListeners(this.client);
        }
        // =============== Setup Additional Handlers =============== //
        // Set up event listener to react to changes in VS Code's configuration
        this.own(vscode.workspace.onDidChangeConfiguration(() => this.handleConfigurationChanged));
    }
    /**
     * Starts the langauge client
     */
    start() {
        return __awaiter(this, void 0, void 0, function* () {
            yield this.client.start();
        });
    }
    getConnectionStatusBarItem() {
        return this.connectionStatusNotification;
    }
    /**
     * Sends notification to language server to instruct it to either connect to or disconnect from MATLAB.
     * @param connectionAction The action - either 'connect' or 'disconnect'
     */
    sendConnectionActionNotification(connectionAction) {
        void this.client.sendNotification(Notifications_1.default.MatlabConnectionClientUpdate, {
            connectionAction
        });
    }
    /**
     * Sets up the connection to the MATLAB language server.
     * Does not start the language client.
     *
     * @param serverModule The path to the language server module
     * @returns The language client
     */
    setupLanguageServer(context) {
        const serverModule = context.asAbsolutePath(path.join('server', 'out', 'index.js'));
        const args = getServerArgs();
        const serverOptions = {
            run: {
                module: serverModule,
                transport: node_1.TransportKind.ipc,
                args
            },
            debug: {
                module: serverModule,
                transport: node_1.TransportKind.ipc,
                options: {
                    // --inspect=6009: runs the server in Node's Inspector mode so
                    // Visual Studio® Code can attach to the server for debugging
                    execArgv: ['--nolazy', '--inspect=6009', '--trace-warnings']
                },
                args
            }
        };
        // Options to control the language client
        const clientOptions = {
            // Register the server for plain text documents
            documentSelector: ['matlab']
        };
        // Create and start the language client
        const client = new node_1.LanguageClient('matlabls', 'MATLAB Language Server', serverOptions, clientOptions);
        // Set up notification listeners
        this.own(client.onNotification(Notifications_1.default.MatlabConnectionServerUpdate, (data) => this.handleConnectionStatusChange(data)), client.onNotification(Notifications_1.default.MatlabLaunchFailed, () => this.handleMatlabLaunchFailed()), client.onNotification(Notifications_1.default.MatlabFeatureUnavailable, () => this.handleFeatureUnavailable()), client.onNotification(Notifications_1.default.MatlabFeatureUnavailableNoMatlab, () => this.handleFeatureUnavailableWithNoMatlab()), client.onNotification(Notifications_1.default.LogTelemetryData, (data) => this.handleTelemetryReceived(data)));
        return client;
    }
    /**
     * Handles user input about whether to connect or disconnect from MATLAB®
     */
    handleChangeMatlabConnection() {
        const connect = 'Connect to MATLAB';
        const disconnect = 'Disconnect from MATLAB';
        const options = [connect, disconnect];
        const isSignInEnabled = LicensingUtils.isSignInSettingEnabled();
        const signOut = 'Sign Out of MATLAB';
        const isLicensed = LicensingUtils.getMinimalLicensingInfo() !== '';
        const isMatlabConnecting = this.connectionStatusNotification.text === exports.CONNECTION_STATUS_LABELS.CONNECTING;
        // Only show signout option when signin setting is enabled, MATLAB is connected and is licensed
        if (isSignInEnabled && isLicensed && this.isMatlabConnected()) {
            options.push(signOut);
        }
        void vscode.window.showQuickPick(options, {
            placeHolder: 'Change MATLAB Connection'
        }).then(choice => {
            if (choice == null) {
                return;
            }
            if (choice === connect) {
                // Opens the browser tab with licensing URL.
                // This will only occur when the tab is accidentally closed by the user and wants to
                // connect to MATLAB
                if (isSignInEnabled && !isLicensed && isMatlabConnecting) {
                    void this.client.sendNotification(Notifications_1.default.LicensingServerUrl);
                }
                this.sendConnectionActionNotification('connect');
            }
            else if (choice === disconnect) {
                this.sendConnectionActionNotification('disconnect');
                this.terminalService.closeTerminal();
            }
            else if (choice === signOut) {
                void this.client.sendNotification(Notifications_1.default.LicensingDelete);
                this.sendConnectionActionNotification('disconnect');
            }
        });
    }
    /**
     * Event handler called when the VS Code configuration is changed by the user
     */
    handleConfigurationChanged() {
        var _a;
        const configuration = vscode.workspace.getConfiguration('MATLAB');
        // Updates the licensing status bar item and listeners based on the `signIn` setting.
        if ((_a = configuration.get(LicensingUtils.LICENSING_SETTING_NAME)) !== null && _a !== void 0 ? _a : false) {
            LicensingUtils.setupLicensingListeners(this.client);
        }
        else {
            LicensingUtils.removeLicensingListeners();
        }
    }
    /**
     * Checks if a connection to MATLAB is currently established.
     *
     * This function determines the connection status by checking if the connection status
     * notification text includes a specific label indicating a successful connection.
     *
     * @returns `true` if MATLAB is connected, otherwise `false`.
     */
    isMatlabConnected() {
        return this.connectionStatusNotification.text.includes(exports.CONNECTION_STATUS_LABELS.CONNECTED);
    }
    /**
     * Handles the notifiaction that the connection to MATLAB has changed (either has connected,
     * disconnected, or is in the process of connecting)
     *
     * @param data The notification data
     */
    handleConnectionStatusChange(data) {
        if (data.connectionStatus === 'connected') {
            this.connectionStatusNotification.text = exports.CONNECTION_STATUS_LABELS.CONNECTED;
            const licensingInfo = LicensingUtils.getMinimalLicensingInfo();
            if (LicensingUtils.isSignInSettingEnabled() && licensingInfo !== '') {
                this.connectionStatusNotification.text += licensingInfo;
            }
        }
        else if (data.connectionStatus === 'disconnected') {
            this.terminalService.closeTerminal();
            if (this.isMatlabConnected()) {
                const message = NotificationConstants_1.default.MATLAB_CLOSED.message;
                const options = NotificationConstants_1.default.MATLAB_CLOSED.options;
                vscode.window.showWarningMessage(message, ...options).then(choice => {
                    if (choice != null) {
                        // Selected to restart MATLAB
                        this.telemetryLogger.logEvent({
                            eventKey: 'ML_VS_CODE_ACTIONS',
                            data: {
                                action_type: 'restartMATLAB',
                                result: ''
                            }
                        });
                        this.sendConnectionActionNotification('connect');
                    }
                }, reject => console.error(reject));
            }
            this.connectionStatusNotification.text = exports.CONNECTION_STATUS_LABELS.NOT_CONNECTED;
        }
        else if (data.connectionStatus === 'connecting') {
            this.connectionStatusNotification.text = exports.CONNECTION_STATUS_LABELS.CONNECTING;
        }
    }
    /**
     * Handles the notification that MATLAB failed to launch successfully. This most likely indicates that
     * either MATLAB is not installed or the installPath setting is not configured correctly.
     */
    handleMatlabLaunchFailed() {
        var _a;
        const message = NotificationConstants_1.default.MATLAB_LAUNCH_FAILED.message;
        const options = NotificationConstants_1.default.MATLAB_LAUNCH_FAILED.options;
        const url = 'https://www.mathworks.com/products/get-matlab.html';
        this.terminalService.closeTerminal();
        const configuration = vscode.workspace.getConfiguration('MATLAB');
        const shouldShowPopup = (_a = configuration.get('showFeatureNotAvailableError')) !== null && _a !== void 0 ? _a : true;
        if (shouldShowPopup) {
            vscode.window.showErrorMessage(message, ...options).then(choice => {
                switch (choice) {
                    case options[0]: // Get MATLAB
                        void vscode.env.openExternal(vscode.Uri.parse(url));
                        break;
                    case options[1]: // Open settings
                        void vscode.commands.executeCommand(OPEN_SETTINGS_COMMAND, MATLAB_INSTALL_PATH_SETTING);
                        break;
                    case options[2]: // Do not show again
                        // Selected to not show again
                        void configuration.update('showFeatureNotAvailableError', false, true);
                        break;
                }
            }, reject => console.error(reject));
        }
    }
    /**
    * Handles the notification that a triggered feature is unavailable without MATLAB running
    */
    handleFeatureUnavailable() {
        var _a;
        const message = NotificationConstants_1.default.FEATURE_UNAVAILABLE.message;
        const options = NotificationConstants_1.default.FEATURE_UNAVAILABLE.options;
        this.terminalService.closeTerminal();
        const configuration = vscode.workspace.getConfiguration('MATLAB');
        const shouldShowPopup = (_a = configuration.get('showFeatureNotAvailableError')) !== null && _a !== void 0 ? _a : true;
        if (shouldShowPopup) {
            vscode.window.showErrorMessage(message, ...options).then(choice => {
                switch (choice) {
                    case options[0]: // Get MATLAB
                        // Selected to start MATLAB
                        this.sendConnectionActionNotification('connect');
                        break;
                    case options[1]: // Do not show again
                        // Selected to not show again
                        void configuration.update('showFeatureNotAvailableError', false, true);
                        break;
                }
            }, reject => console.error(reject));
        }
    }
    /**
     * Handles the notification that a triggered feature is unavailable without MATLAB running,
     * and MATLAB is also unavailable on the system.
     */
    handleFeatureUnavailableWithNoMatlab() {
        var _a;
        const message = NotificationConstants_1.default.FEATURE_UNAVAILABLE_NO_MATLAB.message;
        const options = NotificationConstants_1.default.FEATURE_UNAVAILABLE_NO_MATLAB.options;
        const url = 'https://www.mathworks.com/products/get-matlab.html';
        this.terminalService.closeTerminal();
        const configuration = vscode.workspace.getConfiguration('MATLAB');
        const shouldShowPopup = (_a = configuration.get('showFeatureNotAvailableError')) !== null && _a !== void 0 ? _a : true;
        if (shouldShowPopup) {
            vscode.window.showErrorMessage(message, ...options).then(choice => {
                switch (choice) {
                    case options[0]: // Get MATLAB
                        void vscode.env.openExternal(vscode.Uri.parse(url));
                        break;
                    case options[1]: // Open settings
                        void vscode.commands.executeCommand(OPEN_SETTINGS_COMMAND, MATLAB_INSTALL_PATH_SETTING);
                        break;
                    case options[2]: // Do not show again
                        // Selected to not show again
                        void configuration.update('showFeatureNotAvailableError', false, true);
                }
            }, reject => console.error(reject));
        }
    }
    handleTelemetryReceived(event) {
        event.eventKey = `ML_VS_CODE_${event.eventKey}`;
        this.telemetryLogger.logEvent(event);
    }
    dispose() {
        const _super = Object.create(null, {
            dispose: { get: () => super.dispose }
        });
        return __awaiter(this, void 0, void 0, function* () {
            yield this.client.stop();
            _super.dispose.call(this);
        });
    }
}
/**
 * Gets the arguments with which to launch the language server
 *
 * @param context The extension context
 * @returns An array of arguments
 */
function getServerArgs() {
    var _a, _b, _c;
    const configuration = vscode.workspace.getConfiguration('MATLAB');
    const args = [
        `--matlabInstallPath=${(_a = configuration.get('installPath')) !== null && _a !== void 0 ? _a : ''}`,
        `--matlabConnectionTiming=${(_b = configuration.get('launchMatlab')) !== null && _b !== void 0 ? _b : 'onStart'}`,
        '--snippetIgnoreList=\'For Loop;If Statement;If-Else Statement;While Loop;Try-Catch Statement;Switch Statement;Function Definition;Class Definition;Parallel For Loop;SPMD block\''
    ];
    if ((_c = configuration.get('indexWorkspace')) !== null && _c !== void 0 ? _c : false) {
        args.push('--indexWorkspace');
    }
    return args;
}
/**
 * Handles enabling MATLAB licensing workflows.
 *
 * Checks if the `signIn` setting is enabled. If it is not enabled,
 * updates the setting to enable it and displays a message indicating the workflows
 * have been enabled. If it is already enabled, displays a message indicating that.
 *
 * @param context - The context in which the extension is running.
 * @returns A promise that resolves when the operation is complete.
 */
function handleEnableSignIn() {
    return __awaiter(this, void 0, void 0, function* () {
        const configuration = vscode.workspace.getConfiguration('MATLAB');
        const enable = 'Enable';
        const disable = 'Disable';
        const choices = LicensingUtils.isSignInSettingEnabled() ? [disable] : [enable];
        const choice = yield vscode.window.showQuickPick(choices, {
            placeHolder: 'Manage Sign In Options'
        });
        if (choice == null) {
            return;
        }
        if (choice === 'Enable') {
            yield configuration.update(LicensingUtils.LICENSING_SETTING_NAME, true, vscode.ConfigurationTarget.Global);
            void vscode.window.showInformationMessage('Sign In Options enabled.');
        }
        else if (choice === 'Disable') {
            yield configuration.update(LicensingUtils.LICENSING_SETTING_NAME, false, vscode.ConfigurationTarget.Global);
            void vscode.window.showInformationMessage('Sign In Options disabled.');
        }
    });
}
//# sourceMappingURL=extension.js.map