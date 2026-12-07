"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SectionStylingService = void 0;
// Copyright 2024-2026 The MathWorks, Inc.
const vscode = require("vscode");
const BaseService_1 = require("../../BaseService");
// Define styles for decorating
const BLUE_COLOR = 'rgb(38,140,221)';
const LIGHT_GREY = 'rgb(136,136,136)';
const DARK_GREY = 'rgb(166,166,166)';
const BORDER_BOTTOM_STYLE = '0 0 1px 0';
const BORDER_TOP_STYLE = '1px 0 0 0';
const BLUE_BORDER = {
    borderColor: BLUE_COLOR,
    borderStyle: 'solid',
    isWholeLine: true,
    light: {
        borderColor: BLUE_COLOR
    },
    dark: {
        borderColor: BLUE_COLOR
    }
};
const GREY_BORDER = {
    borderColor: LIGHT_GREY,
    borderStyle: 'solid',
    isWholeLine: true,
    light: {
        borderColor: LIGHT_GREY
    },
    dark: {
        borderColor: DARK_GREY
    }
};
let previousFocusedEditor;
class SectionStylingService extends BaseService_1.default {
    constructor(sectionModel) {
        super();
        this.sectionModel = sectionModel;
        // Set up listeners
        this.own(
        // Listen to section model updates
        this.sectionModel.on('onSectionsUpdated', this._postProcessSectionsData.bind(this)), 
        // Listen to cursor change to highlight the section
        vscode.window.onDidChangeTextEditorSelection((event) => this._handleTextEditorSelectionChange(event)), 
        // Clear the active blue borders for focus out
        vscode.window.onDidChangeActiveTextEditor((editor) => this._handleEditorFocusChange(editor)), vscode.window.onDidChangeWindowState((windowFocusState) => this._handleWindowLostFocus(windowFocusState)));
        // Create decorations
        this._blueBorderTopDecoration = vscode.window.createTextEditorDecorationType(Object.assign({ borderWidth: BORDER_TOP_STYLE }, BLUE_BORDER));
        this._blueBorderBottomDecoration = vscode.window.createTextEditorDecorationType(Object.assign({ borderWidth: BORDER_BOTTOM_STYLE }, BLUE_BORDER));
        this._greyBorderTopDecoration = vscode.window.createTextEditorDecorationType(Object.assign({ borderWidth: BORDER_TOP_STYLE }, GREY_BORDER));
        this._greyBorderBottomDecoration = vscode.window.createTextEditorDecorationType(Object.assign({ borderWidth: BORDER_BOTTOM_STYLE }, GREY_BORDER));
        this._fontWeightBoldDecoration = vscode.window.createTextEditorDecorationType({ fontWeight: 'bold', isWholeLine: true });
        this.own(this._blueBorderTopDecoration, this._blueBorderBottomDecoration, this._greyBorderTopDecoration, this._greyBorderBottomDecoration, this._fontWeightBoldDecoration);
    }
    _postProcessSectionsData({ sectionsData, editor }) {
        const { sectionRanges } = sectionsData;
        if (sectionRanges !== undefined && sectionRanges.length === 0) {
            // If there are no sections, clear the decorations
            this._clearDecorations(editor);
            return;
        }
        const activeEditor = this._getActiveEditor();
        if (activeEditor !== undefined && activeEditor === editor) {
            const cursorPosition = editor.selection.active;
            if (cursorPosition !== undefined) {
                // Highlight active sections to blue and inactive sections to grey
                this._highlightSections(activeEditor, sectionsData, cursorPosition);
                return;
            }
        }
        // Highlight all sections to grey
        this._highlightSections(editor, sectionsData, null);
    }
    _clearDecorations(editor) {
        this._setDecorations(editor, { blue: { top: [], bottom: [] }, grey: { top: [], bottom: [] } }, []);
    }
    _handleWindowLostFocus(windowState) {
        if (!windowState.focused) {
            const activeEditor = this._getActiveEditor();
            // Clear the blue borders when the window lost focus
            if (activeEditor != null) {
                this._clearBlueDecorations(activeEditor);
            }
        }
    }
    _handleEditorFocusChange(editor) {
        if (previousFocusedEditor !== undefined && previousFocusedEditor !== editor) {
            // Clear the blue borders for previous editors when new editor is focused
            this._clearBlueDecorations(previousFocusedEditor);
        }
        previousFocusedEditor = editor;
    }
    _handleTextEditorSelectionChange(event) {
        const editor = event.textEditor;
        const cursorPosition = editor.selection.active;
        const editorSections = this.sectionModel.getSectionsForFile(editor.document.uri);
        if (editorSections === undefined) {
            return;
        }
        if (editorSections.isDirty === true) {
            // Don't highlight sections if section creation is in progress
            // This will create sections with cache data which will be wrong
            return;
        }
        // Don't highlight sections if there is an error
        this._highlightSections(editor, editorSections, cursorPosition);
    }
    _clearBlueDecorations(previousEditor) {
        const sections = this.sectionModel.getSectionsForFile(previousEditor.document.uri);
        if (sections !== undefined && sections.isDirty === false) {
            this._highlightSections(previousEditor, sections, null);
        }
    }
    _getActiveEditor() {
        return vscode.window.activeTextEditor;
    }
    /**
     * Highlights sections in the editor with grey lines if no cursor is present
     * Highlights active section (cursor present) in the editor with blue lines and others in grey line
     * Bold the first line of the sections
     */
    _highlightSections(editor, sections, activeCursorPosition) {
        const startAndEndLines = this._sectionsToStartAndEndLines(sections.sectionRanges);
        const explicitStartAndEndLines = this._sectionsToStartAndEndLines(sections.sectionRanges.filter((section) => section.isExplicit));
        const explicitSectionRanges = this._generateRanges(explicitStartAndEndLines.startLines);
        const lastLineinSection = startAndEndLines.endLines.sort((a, b) => a - b)[startAndEndLines.endLines.length - 1];
        let stylingRanges;
        if (activeCursorPosition !== null) {
            let cursorPositionLine = activeCursorPosition.line;
            if (cursorPositionLine > lastLineinSection) {
                cursorPositionLine = lastLineinSection;
            }
            const focusedSection = this._findFocusedSection(sections, cursorPositionLine);
            if (focusedSection !== undefined) {
                stylingRanges = this._getBlueAndGreyRanges(startAndEndLines, focusedSection);
            }
            else {
                stylingRanges = { blue: { top: [], bottom: [] }, grey: this._getGreyRanges(startAndEndLines) };
            }
        }
        else {
            stylingRanges = { blue: { top: [], bottom: [] }, grey: this._getGreyRanges(startAndEndLines) };
        }
        this._filterFirstAndLastSection(stylingRanges, lastLineinSection, editor.document);
        this._setDecorations(editor, stylingRanges, explicitSectionRanges);
    }
    _getBlueAndGreyRanges(startAndEndLines, focusedSectionRange) {
        const focusedStartLine = focusedSectionRange.range.start.line;
        const focusedEndLine = focusedSectionRange.range.end.line;
        const { startLines, endLines } = startAndEndLines;
        const startLinesWithoutFocusLine = startLines.filter((startLine) => {
            // Remove the start lines if the start is coinciding with
            // focus start or
            // start line is after the focused end line
            // so we can color them blue
            return !((startLine === focusedStartLine) || (startLine === (focusedEndLine + 1)));
        });
        const endLinesWithoutFocusLine = endLines.filter((endLine) => {
            // Remove the end lines if the end is coinciding with
            // focus end or
            // before the focus end line or
            // is it already part of the start lines
            return !(endLine === focusedEndLine ||
                endLine === (focusedStartLine - 1) ||
                startLines.includes(endLine + 1));
        });
        const blue = { top: [], bottom: [] };
        const isTheEndLineAdjacentToStartLine = startLines.includes(focusedEndLine + 1);
        const topBordersToStyle = [focusedStartLine];
        const bottomLineNumbersToStyle = [];
        if (isTheEndLineAdjacentToStartLine) {
            // Style using top borders if the end line is adjacent to the start line
            topBordersToStyle.push(focusedEndLine + 1);
        }
        else {
            bottomLineNumbersToStyle.push(focusedEndLine);
        }
        blue.top = this._generateRanges(topBordersToStyle);
        blue.bottom = this._generateRanges(bottomLineNumbersToStyle);
        return {
            blue,
            grey: {
                top: this._generateRanges(startLinesWithoutFocusLine),
                bottom: this._generateRanges(endLinesWithoutFocusLine)
            }
        };
    }
    _getGreyRanges(startAndEndLines) {
        const { startLines, endLines } = startAndEndLines;
        const endLinesFiltered = endLines.filter((endLine) => !startLines.includes(endLine + 1));
        return { top: this._generateRanges(startLines), bottom: this._generateRanges(endLinesFiltered) };
    }
    _setDecorations(editor, stylingRange, explicitSectionRanges) {
        editor.setDecorations(this._blueBorderTopDecoration, stylingRange.blue.top);
        editor.setDecorations(this._blueBorderBottomDecoration, stylingRange.blue.bottom);
        editor.setDecorations(this._greyBorderTopDecoration, stylingRange.grey.top);
        editor.setDecorations(this._greyBorderBottomDecoration, stylingRange.grey.bottom);
        editor.setDecorations(this._fontWeightBoldDecoration, explicitSectionRanges);
    }
    _generateRanges(lines) {
        return lines.map((line) => new vscode.Range(line, 0, line, Infinity));
    }
    _findFocusedSection(sections, lineNumber) {
        let activeSection;
        if (lineNumber !== undefined && sections.sectionsTree !== undefined) {
            activeSection = sections.sectionsTree.find(lineNumber);
        }
        return activeSection;
    }
    _sectionsToStartAndEndLines(sectionRanges) {
        const startLines = new Set();
        const endLines = new Set();
        sectionRanges.forEach((sectionRange) => {
            const startingIndex = sectionRange.range.start.line;
            const endingIndex = sectionRange.range.end.line;
            startLines.add(startingIndex);
            endLines.add(endingIndex);
        });
        return { startLines: Array.from(startLines), endLines: Array.from(endLines) };
    }
    _filterFirstAndLastSection(stylingRanges, endingLineOfSections, document) {
        const filterByLineNumber = (lineNumber) => (position) => !(position.start.line === lineNumber);
        const startingLineOfDocument = 0;
        stylingRanges.blue.top = stylingRanges.blue.top.filter(filterByLineNumber(startingLineOfDocument));
        stylingRanges.grey.top = stylingRanges.grey.top.filter(filterByLineNumber(startingLineOfDocument));
        stylingRanges.blue.bottom = stylingRanges.blue.bottom.filter(filterByLineNumber(endingLineOfSections));
        stylingRanges.grey.bottom = stylingRanges.grey.bottom.filter(filterByLineNumber(endingLineOfSections));
    }
}
exports.SectionStylingService = SectionStylingService;
exports.default = SectionStylingService;
//# sourceMappingURL=SectionStylingService.js.map