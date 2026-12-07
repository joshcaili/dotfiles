"use strict";
// Copyright 2024-2025 The MathWorks, Inc.
Object.defineProperty(exports, "__esModule", { value: true });
exports.PromptState = exports.Capability = void 0;
var Capability;
(function (Capability) {
    Capability["InteractiveCommandLine"] = "InteractiveCommandLine";
    Capability["Swing"] = "Swing";
    Capability["ComplexSwing"] = "ComplexSwing";
    Capability["LocalClient"] = "LocalClient";
    Capability["WebWindow"] = "WebWindow";
    Capability["ModalDialogs"] = "ModalDialogs";
    Capability["Debugging"] = "Debugging";
})(Capability || (exports.Capability = Capability = {}));
var PromptState;
(function (PromptState) {
    PromptState["INITIALIZING"] = "INITIALIZING";
    PromptState["READY"] = "READY";
    PromptState["BUSY"] = "BUSY";
    PromptState["DEBUG"] = "DEBUG";
    PromptState["INPUT"] = "INPUT";
    PromptState["PAUSE"] = "PAUSE";
    PromptState["MORE"] = "MORE";
    PromptState["COMPLETING_BLOCK"] = "COMPLETING_BLOCK";
})(PromptState || (exports.PromptState = PromptState = {}));
//# sourceMappingURL=MVMInterface.js.map