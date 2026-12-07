'use strict';

var obsidian = require('obsidian');
var state = require('@codemirror/state');
var view = require('@codemirror/view');
var createVisualJump = require('./visual-jump.cjs').createVisualJump;
const { createFieldKeys, isCancelKey } = require('./field-keys.cjs');

/******************************************************************************
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
***************************************************************************** */

function __awaiter(thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
}

typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
};

/**
 * Flash Plugin Type Definitions
 */
// ===== Settings =====
/**
 * Plugin settings configuration
 */
class Settings {
    constructor() {
        // Full alphabet with home row priority: asdfghjkl (home) → qwertyuiop (top) → zxcvbnm (bottom)
        this.letters = 'asdfghjklqwertyuiopzxcvbnm';
        // Unicode-aware regex for jump-to-anywhere
        this.jumpToAnywhereRegex = '(?<![\p{L}\p{N}_])[\p{L}\p{N}]{3,}(?![\p{L}\p{N}_])';
        // Jump to Anywhere settings
        this.jumpAnywhereJumpPosition = 'after-last-char';
        this.jumpAnywhereJumpPositionCapital = 'first-char';
        // Flash mode settings
        this.flashCaseSensitive = false;
        this.flashJumpPosition = 'match-end';
        this.flashJumpPositionCapital = 'match-start';
        this.flashCharacterCount = 2;
        // Flash visual settings
        this.flashLabelBackground = '#F47D1A';
        this.flashLabelColor = '#000000';
        this.flashMatchHighlight = '#F47D1A';
        this.flashDimOpacity = 0.4;
        this.flashInheritFont = true;
    }
}

/**
 * Flash Plugin Settings Tab
 * Provides UI for configuring plugin settings.
 */
/**
 * Settings tab for the Flash plugin
 */
class FlashSettingsTab extends obsidian.PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }
    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Flash Settings' });
        // Reset to defaults button
        new obsidian.Setting(containerEl)
            .setName('Reset to defaults')
            .setDesc('Reset all settings to their default values.')
            .addButton((button) => {
                button.setButtonText('Reset')
                    .onClick(() => __awaiter(this, void 0, void 0, function* () {
                        const defaults = new Settings();
                        Object.assign(this.plugin.settings, defaults);
                        yield this.plugin.saveData(this.plugin.settings);
                        this.plugin.applyFlashStyles();
                        this.display(); // Refresh the settings UI
                    }));
            });
        // ===== General Settings =====
        containerEl.createEl('h3', { text: 'General' });
        // Hint characters setting
        new obsidian.Setting(containerEl)
            .setName('Characters used for jump hints')
            .setDesc('The characters used for Flash and Regex jump labels.')
            .addText(cb => {
                cb.setValue(this.plugin.settings.letters)
                    .onChange((value) => {
                        this.plugin.settings.letters = value;
                        this.plugin.saveData(this.plugin.settings);
                    });
            });
        // ===== Jump to Anywhere Settings =====
        containerEl.createEl('h3', { text: 'Jump to Anywhere' });
        // Jump to anywhere regex
        new obsidian.Setting(containerEl)
            .setName('Regex pattern')
            .setDesc("Regex based navigating in editor mode. Use \p{L} for Unicode letters, \p{N} for numbers.")
            .addText((text) => text
                .setPlaceholder('Custom Regex')
                .setValue(this.plugin.settings.jumpToAnywhereRegex)
                .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                    this.plugin.settings.jumpToAnywhereRegex = value;
                    yield this.plugin.saveData(this.plugin.settings);
                })));
        // Jump to Anywhere position dropdown (lowercase)
        new obsidian.Setting(containerEl)
            .setName('Jump position (lowercase)')
            .setDesc('Cursor position when pressing lowercase label.')
            .addDropdown((dropdown) => {
                dropdown
                    .addOption('first-char', 'First character of the word')
                    .addOption('last-char', 'Last character of the word')
                    .addOption('after-last-char', 'After last character of the word')
                    .setValue(this.plugin.settings.jumpAnywhereJumpPosition)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.jumpAnywhereJumpPosition = value;
                        yield this.plugin.saveData(this.plugin.settings);
                    }));
            });
        // Jump to Anywhere position dropdown (uppercase)
        new obsidian.Setting(containerEl)
            .setName('Jump position (uppercase)')
            .setDesc('Cursor position when pressing Shift. For multi-letter labels, if any letter is uppercase, this position is used.')
            .addDropdown((dropdown) => {
                dropdown
                    .addOption('first-char', 'First character of the word')
                    .addOption('last-char', 'Last character of the word')
                    .addOption('after-last-char', 'After last character of the word')
                    .setValue(this.plugin.settings.jumpAnywhereJumpPositionCapital)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.jumpAnywhereJumpPositionCapital = value;
                        yield this.plugin.saveData(this.plugin.settings);
                    }));
            });
        // ===== Flash Settings =====
        containerEl.createEl('h3', { text: 'Flash Mode' });
        // Case sensitivity toggle
        new obsidian.Setting(containerEl)
            .setName('Case sensitive')
            .setDesc('If enabled, the search will be case sensitive.')
            .addToggle((toggle) => {
                toggle.setValue(this.plugin.settings.flashCaseSensitive)
                    .onChange((state) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashCaseSensitive = state;
                        yield this.plugin.saveData(this.plugin.settings);
                    }));
            });
        // Character count setting
        new obsidian.Setting(containerEl)
            .setName('Minimum characters to show labels')
            .setDesc('Start showing jump labels after typing this many characters. You can type more to narrow matches.')
            .addText((text) => {
                text.setValue(String(this.plugin.settings.flashCharacterCount))
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        const num = Number(value);
                        if (!isNaN(num)) {
                            this.plugin.settings.flashCharacterCount = num;
                            yield this.plugin.saveData(this.plugin.settings);
                        }
                    }));
                text.inputEl.type = "number";
            });
        // Jump position dropdown (lowercase)
        new obsidian.Setting(containerEl)
            .setName('Jump position (lowercase)')
            .setDesc('Cursor position when pressing lowercase label.')
            .addDropdown((dropdown) => {
                dropdown
                    .addOption('match-start', 'Match start')
                    .addOption('match-end', 'Match end')
                    .addOption('after-match-end', 'After match end')
                    .addOption('word-start', 'Word start')
                    .addOption('word-end', 'Word end')
                    .addOption('after-word-end', 'After word end')
                    .setValue(this.plugin.settings.flashJumpPosition)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashJumpPosition = value;
                        yield this.plugin.saveData(this.plugin.settings);
                    }));
            });
        // Jump position dropdown (uppercase)
        new obsidian.Setting(containerEl)
            .setName('Jump position (uppercase)')
            .setDesc('Cursor position when pressing Shift. For multi-letter labels, if any letter is uppercase, this position is used.')
            .addDropdown((dropdown) => {
                dropdown
                    .addOption('match-start', 'Match start')
                    .addOption('match-end', 'Match end')
                    .addOption('after-match-end', 'After match end')
                    .addOption('word-start', 'Word start')
                    .addOption('word-end', 'Word end')
                    .addOption('after-word-end', 'After word end')
                    .setValue(this.plugin.settings.flashJumpPositionCapital)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashJumpPositionCapital = value;
                        yield this.plugin.saveData(this.plugin.settings);
                    }));
            });
        // ===== Styling Settings =====
        containerEl.createEl('h3', { text: 'Styling' });
        // Label background color
        new obsidian.Setting(containerEl)
            .setName('Label background color')
            .setDesc('Background color for jump labels (default: #ffba42)')
            .addColorPicker((color) => {
                color.setValue(this.plugin.settings.flashLabelBackground)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashLabelBackground = value;
                        yield this.plugin.saveData(this.plugin.settings);
                        this.plugin.applyFlashStyles();
                    }));
            });
        // Label text color
        new obsidian.Setting(containerEl)
            .setName('Label text color')
            .setDesc('Text color for jump labels (default: #000000)')
            .addColorPicker((color) => {
                color.setValue(this.plugin.settings.flashLabelColor)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashLabelColor = value;
                        yield this.plugin.saveData(this.plugin.settings);
                        this.plugin.applyFlashStyles();
                    }));
            });
        // Match highlight color
        new obsidian.Setting(containerEl)
            .setName('Match highlight color')
            .setDesc('Text color and background tint for matched characters (default: #F47D1A)')
            .addColorPicker((color) => {
                color.setValue(this.plugin.settings.flashMatchHighlight)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashMatchHighlight = value;
                        yield this.plugin.saveData(this.plugin.settings);
                        this.plugin.applyFlashStyles();
                    }));
            });
        // Dim opacity slider
        new obsidian.Setting(containerEl)
            .setName('Dim opacity')
            .setDesc('Opacity of non-matching text during search (0-1)')
            .addSlider((slider) => {
                slider.setLimits(0, 1, 0.1)
                    .setValue(this.plugin.settings.flashDimOpacity)
                    .setDynamicTooltip()
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashDimOpacity = value;
                        yield this.plugin.saveData(this.plugin.settings);
                        this.plugin.applyFlashStyles();
                    }));
            });
        // Font inheritance toggle
        new obsidian.Setting(containerEl)
            .setName('Inherit font from text')
            .setDesc('Labels inherit font family and size from matched text')
            .addToggle((toggle) => {
                toggle.setValue(this.plugin.settings.flashInheritFont)
                    .onChange((value) => __awaiter(this, void 0, void 0, function* () {
                        this.plugin.settings.flashInheritFont = value;
                        yield this.plugin.saveData(this.plugin.settings);
                    }));
            });
    }
}

/**
 * CM6 Widget for rendering hint labels in the editor.
 */
/**
 * Widget that renders a hint label at a specific position in the CM6 editor.
 */
class HintWidget extends view.WidgetType {
    constructor(mark, type, matchedEventKey) {
        super();
        this.mark = mark;
        this.type = type;
        this.matchedEventKey = matchedEventKey;
    }
    eq(other) {
        return other.mark === this.mark && other.matchedEventKey === this.matchedEventKey;
    }
    toDOM(editorView) {
        const wrapper = editorView.dom.ownerDocument.createElement('span');
        wrapper.className = 'flash-hint-label';
        wrapper.textContent = this.mark;
        // Add matched class if prefix matches
        if (this.matchedEventKey &&
            this.mark.toUpperCase().startsWith(this.matchedEventKey.toUpperCase())) {
            wrapper.classList.add('matched');
        }
        return wrapper;
    }
    ignoreEvent() {
        return false;
    }
}

/**
 * CM6 Plugin for managing hint decorations in the editor.
 */
/**
 * CM6 view plugin that manages hint label decorations.
 * Handles rendering, filtering, and cleanup of hints.
 */
class WidgetPlugin {
    constructor(_view) {
        this.links = [];
        this.matchedEventKey = undefined;
        this.links = [];
        this.matchedEventKey = undefined;
        this.decorations = view.Decoration.none;
    }
    /**
     * Sets the hints to display
     */
    setLinks(links) {
        this.links = links;
        this.matchedEventKey = undefined;
    }
    /**
     * Clears all hints
     */
    clean() {
        this.links = [];
        this.matchedEventKey = undefined;
    }
    /**
     * Filters hints by prefix key (for two-letter hint selection)
     */
    filterWithEventKey(eventKey) {
        if (eventKey.length !== 1)
            return;
        this.links = this.links.filter(v => v.letter.length === 2 &&
            v.letter[0].toUpperCase() === eventKey.toUpperCase());
        this.matchedEventKey = eventKey;
    }
    /**
     * Whether any hints are visible
     */
    get visible() {
        return this.links.length > 0;
    }
    /**
     * Updates decorations based on current hints
     */
    update(update) {
        if (update.docChanged) this.clean();
        const widgets = this.links.map(x => {
            // Position label at end of link text
            const endPosition = x.index + x.linkText.length;
            return view.Decoration.widget({
                widget: new HintWidget(x.letter, x.type, this.matchedEventKey),
                side: 1,
            }).range(endPosition);
        });
        this.decorations = view.Decoration.set(widgets, true); // true for sorting
    }
}

/**
 * Hint label generation utilities.
 * Generates letter sequences for hint labels, supporting prefix-based expansion.
 */
/**
 * Generate hint labels from an alphabet.
 * Uses single letters first, then two-letter prefixes when needed.
 * Labels are generated in lowercase for a cleaner visual appearance.
 *
 * @param alphabet - Letters to use for generating hints (e.g., "sadfjklewcmpgh")
 * @param count - Number of hint labels needed
 * @param excludedChars - Optional set of characters to exclude from labels (e.g., next chars after matches)
 * @returns Array of hint labels (lowercase)
 */
function generateHintLabels(alphabet, count, excludedChars) {
    // Filter out excluded characters from alphabet
    let filteredAlphabet = alphabet.toLowerCase();
    if (excludedChars && excludedChars.size > 0) {
        filteredAlphabet = Array.from(filteredAlphabet)
            .filter(c => !excludedChars.has(c))
            .join('');
    }
    // If all letters are excluded, fall back to original alphabet
    if (filteredAlphabet.length === 0) {
        filteredAlphabet = alphabet.toLowerCase();
    }
    const alphabetLowercase = filteredAlphabet;
    let prefixCount = Math.ceil((count - alphabetLowercase.length) / (alphabetLowercase.length - 1));
    // ensure 0 <= prefixCount <= alphabet.length
    prefixCount = Math.max(prefixCount, 0);
    prefixCount = Math.min(prefixCount, alphabetLowercase.length);
    const prefixes = ['', ...Array.from(alphabetLowercase.slice(0, prefixCount))];
    const labels = [];
    for (let i = 0; i < prefixes.length; i++) {
        const prefix = prefixes[i];
        for (let j = 0; j < alphabetLowercase.length; j++) {
            if (labels.length < count) {
                const letter = alphabetLowercase[j];
                if (prefix === '') {
                    // Skip letters that are used as prefixes (they need second letter)
                    // Use contains() for Obsidian compatibility, fallback to includes()
                    const hasPrefix = prefixes.contains ? prefixes.contains(letter) : prefixes.includes(letter);
                    if (!hasPrefix) {
                        labels.push(letter);
                    }
                }
                else {
                    labels.push(prefix + letter);
                }
            }
            else {
                break;
            }
        }
    }
    return labels;
}

/**
 * @param offset - Index offset to add to all matches
 * @returns Array of detected links (without labels)
 */

/**
 * Get visible lines content for CM6 editor
 * @param cmEditor - CM6 EditorView instance
 * @returns Object with index (start offset) and content (visible text)
 */
function getVisibleLinesCM6(cmEditor) {
    var _a;
    let { from, to } = cmEditor.viewport;
    // @ts-ignore - accessing internal viewState for pixel-precise viewport
    if ((_a = cmEditor.viewState) === null || _a === void 0 ? void 0 : _a.pixelViewport) {
        // @ts-ignore
        const pixelViewport = cmEditor.viewState.pixelViewport;
        // @ts-ignore
        const lines = cmEditor.viewState.viewportLines;
        if (lines === null || lines === void 0 ? void 0 : lines.length) {
            const pixelTop = pixelViewport.top;
            const pixelBottom = pixelViewport.bottom;
            // Adjust 'from' - first line whose bottom edge is below pixel top
            // @ts-ignore
            const firstVisibleLine = lines.find((line) => line.top + line.height > pixelTop);
            if (firstVisibleLine) {
                from = firstVisibleLine.from;
            }
            // Adjust 'to' - last line whose top edge is above pixel bottom
            // @ts-ignore
            const lastVisibleLine = [...lines].reverse().find((line) => line.top < pixelBottom);
            if (lastVisibleLine) {
                to = lastVisibleLine.to;
            }
        }
    }
    const content = cmEditor.state.sliceDoc(from, to);
    return { index: from, content };
}


/**
 * Escapes special regex characters in a string for safe use in RegExp.
 * Does not escape hyphen (-) as user input is not placed inside character classes.
 */
function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Adjusts match index to ensure cursor lands on actual text, not markdown formatting.
 *
 * The regex match index can sometimes point to markdown syntax characters (*, `, _, etc.)
 * instead of the actual matched text. This function verifies the position and corrects it
 * by finding where the matched text actually starts.
 *
 * Works with all Unicode scripts (Latin, Cyrillic, CJK, etc.)
 *
 * @param content - The text content being searched
 * @param matchIndex - The original match index from regex
 * @param matchedText - The text that was matched
 * @returns Corrected index pointing to the first character of the matched text
 */
function adjustIndexForFormatting(content, matchIndex, matchedText) {
    if (!matchedText || matchIndex < 0 || matchIndex >= content.length) {
        return matchIndex;
    }
    const firstMatchChar = matchedText[0].toLowerCase();
    // Check if position is already correct
    if (content[matchIndex].toLowerCase() === firstMatchChar) {
        return matchIndex;
    }
    // Position is wrong - search forward to find where the matched text actually starts
    // This handles cases where matchIndex lands on markdown formatting (**, `, _, etc.)
    const maxSearch = Math.min(matchIndex + 20, content.length);
    for (let i = matchIndex; i < maxSearch; i++) {
        if (content[i].toLowerCase() === firstMatchChar) {
            // Found potential start - verify more characters match if possible
            if (matchedText.length > 1) {
                const nextCharsToCheck = Math.min(matchedText.length - 1, content.length - i - 1);
                let matches = true;
                for (let j = 1; j <= nextCharsToCheck; j++) {
                    if (content[i + j].toLowerCase() !== matchedText[j].toLowerCase()) {
                        matches = false;
                        break;
                    }
                }
                if (matches) {
                    return i;
                }
            }
            else {
                // Single character match
                return i;
            }
        }
    }
    // Also search backward in case the index is after the text
    const minSearch = Math.max(0, matchIndex - 10);
    for (let i = matchIndex - 1; i >= minSearch; i--) {
        if (content[i].toLowerCase() === firstMatchChar) {
            if (matchedText.length > 1) {
                const nextCharsToCheck = Math.min(matchedText.length - 1, content.length - i - 1);
                let matches = true;
                for (let j = 1; j <= nextCharsToCheck; j++) {
                    if (content[i + j].toLowerCase() !== matchedText[j].toLowerCase()) {
                        matches = false;
                        break;
                    }
                }
                if (matches) {
                    return i;
                }
            }
            else {
                return i;
            }
        }
    }
    // Couldn't find correct position, return original
    return matchIndex;
}
/**
 * Maximum number of matches to prevent performance issues with broad regex patterns.
 */
const MAX_MATCHES$1 = 10000;
/**
 * Dangerous regex patterns that can cause ReDoS or performance issues.
 * These patterns are checked against the raw regex string.
 */
const DANGEROUS_PATTERNS = [
    /(\+|\*|\{[0-9,]+\})\s*(\+|\*|\{[0-9,]+\})/,
    /\(\?[^)]*\([^)]*\)[^)]*\)\s*[+*]/, // Nested groups with quantifiers
];
/**
 * Validates a regex pattern for safety and correctness.
 * Returns an error message if invalid, or null if valid.
 */
function validateRegex(pattern) {
    // Check for dangerous patterns that could cause ReDoS
    for (const dangerous of DANGEROUS_PATTERNS) {
        if (dangerous.test(pattern)) {
            return 'Regex pattern contains potentially dangerous nested quantifiers';
        }
    }
    // Check for very long patterns that could be problematic
    if (pattern.length > 1000) {
        return 'Regex pattern is too long (max 1000 characters)';
    }
    // Try to compile the regex to check for syntax errors
    try {
        new RegExp(pattern, 'u');
    }
    catch (e) {
        // Try without unicode flag as fallback
        try {
            new RegExp(pattern);
        }
        catch (e2) {
            return `Invalid regex pattern: ${e2.message}`;
        }
    }
    return null;
}
function extractRegexpBlocks(content, offset, regexp, letters, caseSensitive) {
    var _a;
    // Validate regex before use
    const validationError = validateRegex(regexp);
    if (validationError) {
        console.warn('Regex validation failed:', validationError);
        return [];
    }
    let regExUrl;
    // Try Unicode mode first, fallback to ASCII mode for backward compatibility
    try {
        regExUrl = caseSensitive ? new RegExp(regexp, 'gu') : new RegExp(regexp, 'igu');
    }
    catch (e) {
        console.warn('Unicode regex failed, falling back to ASCII mode:', e);
        regExUrl = caseSensitive ? new RegExp(regexp, 'g') : new RegExp(regexp, 'ig');
    }
    let linksWithIndex = [];
    let regExResult;
    let lastIndex = -1;
    let matchCount = 0;
    while ((regExResult = regExUrl.exec(content))) {
        // Protection against infinite loops from zero-length matches
        if (regExUrl.lastIndex === lastIndex) {
            regExUrl.lastIndex++;
            continue;
        }
        lastIndex = regExUrl.lastIndex;
        // Limit total matches to prevent performance issues
        if (++matchCount > MAX_MATCHES$1) {
            console.warn(`Regex matched more than ${MAX_MATCHES$1} times, stopping early`);
            break;
        }
        // Use capture group if available, otherwise fall back to full match
        const linkText = (_a = regExResult[1]) !== null && _a !== void 0 ? _a : regExResult[0];
        // Adjust index to skip markdown formatting characters (`, *, _, etc.)
        // This ensures the cursor lands on actual text, not formatting syntax
        const adjustedIndex = adjustIndexForFormatting(content, regExResult.index, linkText);
        linksWithIndex.push({
            index: adjustedIndex + offset,
            type: "regex",
            linkText,
        });
    }
    const linkHintLetters = generateHintLabels(letters, linksWithIndex.length);
    const linksWithLetter = [];
    linksWithIndex
        .sort((x, y) => x.index - y.index)
        .forEach((linkHint, i) => {
            linksWithLetter.push(Object.assign({ letter: linkHintLetters[i] }, linkHint));
        });
    return linksWithLetter.filter(link => link.letter);
}

/**
 * CM6 Source mode regex processor.
 * Detects regex matches in visible content.
 */
class SourceRegexProcessor {
    constructor(editor, letters, regexp, caseSensitive) {
        this.cmEditor = editor;
        this.letters = letters;
        this.regexp = regexp;
        this.caseSensitive = caseSensitive;
    }
    init() {
        const { letters, regexp } = this;
        const { index, content } = this.getVisibleLines();
        return extractRegexpBlocks(content, index, regexp, letters, this.caseSensitive);
    }
    getVisibleLines() {
        return getVisibleLinesCM6(this.cmEditor);
    }
}

/**
 * Keyboard mapping utilities for non-Latin keyboard layouts.
 * Maps physical key positions to Latin characters for hint selection.
 */
/**
 * Cyrillic to Latin keyboard mapping (based on standard Russian keyboard layout)
 * Maps physical key positions: Cyrillic letter → Latin letter on same key
 */
const CYRILLIC_TO_LATIN = {
    'й': 'q', 'ц': 'w', 'у': 'e', 'к': 'r', 'е': 't', 'н': 'y', 'г': 'u', 'ш': 'i', 'щ': 'o', 'з': 'p',
    'ф': 'a', 'ы': 's', 'в': 'd', 'а': 'f', 'п': 'g', 'р': 'h', 'о': 'j', 'л': 'k', 'д': 'l',
    'я': 'z', 'ч': 'x', 'с': 'c', 'м': 'v', 'и': 'b', 'т': 'n', 'ь': 'm',
    'Й': 'Q', 'Ц': 'W', 'У': 'E', 'К': 'R', 'Е': 'T', 'Н': 'Y', 'Г': 'U', 'Ш': 'I', 'Щ': 'O', 'З': 'P',
    'Ф': 'A', 'Ы': 'S', 'В': 'D', 'А': 'F', 'П': 'G', 'Р': 'H', 'О': 'J', 'Л': 'K', 'Д': 'L',
    'Я': 'Z', 'Ч': 'X', 'С': 'C', 'М': 'V', 'И': 'B', 'Т': 'N', 'Ь': 'M',
    // Additional characters on Russian keyboard
    'х': '[', 'ъ': ']', 'ж': ';', 'э': "'", 'б': ',', 'ю': '.',
    'Х': '{', 'Ъ': '}', 'Ж': ':', 'Э': '"', 'Б': '<', 'Ю': '>',
};
/**
 * Modifier keys that should be ignored during hint selection
 */
const MODIFIER_KEYS = new Set([
    'Shift', 'Meta', 'Escape', 'Control', 'Alt',
    'CapsLock', 'Tab', 'Backspace', 'Enter'
]);
/**
 * Detects if a string contains Cyrillic characters
 */
function isCyrillic(str) {
    return /[Ѐ-ӿ]/.test(str);
}
/**
 * Converts Cyrillic letters to Latin based on keyboard layout position.
 * Used to map Cyrillic keypresses to Latin labels.
 */
function convertToLatin(str) {
    return str.split('').map(char => CYRILLIC_TO_LATIN[char] || char).join('');
}
/**
 * Normalizes a keypress to its Latin equivalent.
 * Handles Cyrillic input by mapping to physical key position.
 */
function normalizeKeypress(key) {
    if (isCyrillic(key)) {
        return convertToLatin(key);
    }
    return key;
}
/**
 * Checks if a key is a modifier key that should be ignored
 */
function isModifierKey(key) {
    return MODIFIER_KEYS.has(key);
}

/**
 * Utilities for extracting visible content from CodeMirror editors.
 * Supports both CM5 (legacy) and CM6 (modern) editor APIs.
 */
/**
 * Get visible content from a Legacy CM5 editor
 * @param editor - CM5 Editor instance
 * @returns Visible content with start index offset
 */
function getVisibleContentCM5(editor) {
    const scrollInfo = editor.getScrollInfo();
    const { line: from } = editor.coordsChar({ left: 0, top: 0 }, 'page');
    const { line: to } = editor.coordsChar({ left: scrollInfo.left, top: scrollInfo.top + scrollInfo.height });
    const startIndex = editor.indexFromPos({ ch: 0, line: from });
    const content = editor.getRange({ ch: 0, line: from }, { ch: 0, line: to + 1 });
    return { startIndex, content };
}
/**
 * Get visible content from a CM6 editor
 * @param editor - CM6 EditorView instance
 * @returns Visible content with start index offset
 */
function getVisibleContentCM6(editor) {
    var _a, _b, _c, _d;
    let { from, to } = editor.viewport;
    // For CM6 get real visible lines top
    // @ts-ignore - accessing internal viewState
    if ((_b = (_a = editor.viewState) === null || _a === void 0 ? void 0 : _a.pixelViewport) === null || _b === void 0 ? void 0 : _b.top) {
        // @ts-ignore
        const pixelOffsetTop = editor.viewState.pixelViewport.top;
        // @ts-ignore
        const lines = editor.viewState.viewportLines;
        // @ts-ignore
        from = (_d = (_c = lines.filter(line => line.top > pixelOffsetTop)[0]) === null || _c === void 0 ? void 0 : _c.from) !== null && _d !== void 0 ? _d : from;
    }
    const content = editor.state.sliceDoc(from, to);
    return { startIndex: from, content };
}

/**
 * Regex-based text matching utilities.
 * Includes safety validations and formatting adjustment.
 */
/**
 * Maximum number of matches to prevent performance issues
 */
const MAX_MATCHES = 10000;
/**
 * Find regex matches in content with safety protections
 *
 * @param content - Text to search
 * @param offset - Index offset to add to matches
 * @param pattern - Regex pattern string
 * @param alphabet - Letters for hint labels
 * @param caseSensitive - Whether match is case sensitive
 * @returns Array of matches with hint labels
 */
function findRegexMatches(content, offset, pattern, alphabet, caseSensitive) {
    var _a;
    // Validate regex
    const validationError = validateRegex(pattern);
    if (validationError) {
        console.warn('Regex validation failed:', validationError);
        return [];
    }
    // Create regex with appropriate flags
    let regex;
    try {
        regex = caseSensitive ? new RegExp(pattern, 'gu') : new RegExp(pattern, 'igu');
    }
    catch (e) {
        console.warn('Unicode regex failed, falling back to ASCII mode:', e);
        regex = caseSensitive ? new RegExp(pattern, 'g') : new RegExp(pattern, 'ig');
    }
    const matches = [];
    let regExResult;
    let lastIndex = -1;
    let matchCount = 0;
    while ((regExResult = regex.exec(content))) {
        // Protection against infinite loops from zero-length matches
        if (regex.lastIndex === lastIndex) {
            regex.lastIndex++;
            continue;
        }
        lastIndex = regex.lastIndex;
        // Limit total matches
        if (++matchCount > MAX_MATCHES) {
            console.warn(`Regex matched more than ${MAX_MATCHES} times, stopping early`);
            break;
        }
        const linkText = (_a = regExResult[1]) !== null && _a !== void 0 ? _a : regExResult[0];
        const adjustedIndex = adjustIndexForFormatting(content, regExResult.index, linkText);
        matches.push({
            index: adjustedIndex + offset,
            type: 'regex',
            linkText,
        });
    }
    const labels = generateHintLabels(alphabet, matches.length);
    return matches
        .sort((a, b) => a.index - b.index)
        .map((match, i) => (Object.assign({ letter: labels[i] }, match)))
        .filter(match => match.letter);
}

/**
 * Popover factory for creating hint label DOM elements.
 * Unified popover creation for all rendering contexts.
 */
/**
 * Creates a popover DOM element for a hint label
 *
 * @param config - Popover configuration
 * @returns HTMLElement for the popover
 */
function createPopover(config) {
    const { label, type, matchedPrefix } = config;
    const popover = activeDocument.createElement('div');
    popover.classList.add('jl');
    popover.classList.add('jl-' + type);
    popover.classList.add('popover');
    if (matchedPrefix && label.toUpperCase().startsWith(matchedPrefix.toUpperCase())) {
        popover.classList.add('matched');
    }
    popover.textContent = label;
    return popover;
}
/**
 * Renders hint popovers in a CM5 editor
 *
 * @param editor - CM5 Editor instance
 * @param hints - Array of hints to render
 */
function renderSourceHints(editor, hints) {
    hints.forEach(hint => {
        const pos = editor.posFromIndex(hint.index);
        const popover = createPopover({ label: hint.letter, type: hint.type });
        // The fourth parameter is undocumented - it specifies widget placement
        editor.addWidget(pos, popover, false, 'over');
    });
}

/**
 * Legacy CM5 regex processor.
 * Detects regex matches in visible content.
 */
class LegacyRegexProcessor {
    constructor(editor, pattern, letters, caseSensitive) {
        this.editor = editor;
        this.pattern = pattern;
        this.letters = letters;
        this.caseSensitive = caseSensitive;
    }
    init() {
        const { startIndex, content } = this.getVisibleContent();
        const hints = this.findMatches(content, startIndex);
        this.render(hints);
        return hints;
    }
    getVisibleContent() {
        return getVisibleContentCM5(this.editor);
    }
    findMatches(content, offset) {
        const { pattern, letters, caseSensitive } = this;
        return findRegexMatches(content, offset, pattern, letters, caseSensitive);
    }
    render(hints) {
        renderSourceHints(this.editor, hints);
    }
}



/**
 * Match detector for Flash mode.
 * Finds text matches and assigns hint labels.
 */
/**
 * Detects matches in visible content for Flash mode.
 */
class FlashMatchDetector {
    constructor(editor, settings) {
        this.editor = editor;
        this.settings = settings;
    }
    /**
     * Find all matches for the search string in visible content.
     * Returns matches with assigned hint labels.
     */
    findMatches(searchString) {
        // Handle empty search string
        if (!searchString) {
            return [];
        }
        // Get visible content from editor
        const { index, content } = getVisibleLinesCM6(this.editor);
        // Handle empty content
        if (!content) {
            return [];
        }
        // Escape special regex characters for safe literal matching
        const escapedSearch = escapeRegex(searchString);
        // Pattern matches anywhere - jump position is calculated in controller
        const pattern = escapedSearch;
        // Create regex with appropriate flags
        let regex;
        try {
            regex = this.settings.flashCaseSensitive
                ? new RegExp(pattern, 'gu')
                : new RegExp(pattern, 'igu');
        }
        catch (e) {
            // Fallback to non-unicode regex if needed
            console.warn('Unicode regex failed, using fallback:', e);
            regex = this.settings.flashCaseSensitive
                ? new RegExp(escapedSearch, 'g')
                : new RegExp(escapedSearch, 'ig');
        }
        // Find all matches and collect next characters
        const matches = [];
        const nextChars = new Set();
        let match;
        while ((match = regex.exec(content)) !== null) {
            matches.push({
                index: match.index + index,
                matchLength: searchString.length,
                linkText: match[0],
                letter: '',
                type: 'flash'
            });
            // Collect the character immediately after the match (flash.nvim style)
            // This prevents labels from conflicting with search extension
            const nextCharIndex = match.index + match[0].length;
            if (nextCharIndex < content.length) {
                const nextChar = content[nextCharIndex].toLowerCase();
                // Only exclude printable characters (not whitespace or newlines)
                if (nextChar && /\S/.test(nextChar)) {
                    nextChars.add(nextChar);
                }
            }
            // Protection against infinite loops from zero-length matches
            if (match.index === regex.lastIndex) {
                regex.lastIndex++;
            }
        }
        // Filter to only truly visible ranges (viewport includes off-screen buffer)
        // CM6's viewport is larger than the visible screen for smooth scrolling,
        // so we must filter to visibleRanges to avoid assigning labels to off-screen matches
        const visibleRanges = this.editor.visibleRanges;
        const visibleMatches = matches.filter(match => {
            return visibleRanges.some(range => match.index >= range.from && match.index < range.to);
        });
        // Generate labels, excluding characters that appear after matches
        // This ensures pressing a "next char" always extends the search rather than jumping
        const labels = generateHintLabels(this.settings.letters, visibleMatches.length, nextChars);
        // Assign labels to visible matches (matches are already in order by index)
        for (let i = 0; i < visibleMatches.length && i < labels.length; i++) {
            visibleMatches[i].letter = labels[i];
        }
        // Return only visible matches that have labels assigned
        return visibleMatches.filter(m => m.letter);
    }
}

/**
 * Search panel displaying current search string in top-right corner.
 * Shows real-time feedback as the user types in Flash mode.
 */
class FlashSearchPanel {
    constructor() {
        this.panel = null;
        this.textEl = null;
        this.cursorEl = null;
    }
    /**
     * Create and attach panel to container.
     * @param container - The DOM element to attach the panel to
     */
    create(container) {
        const doc = container.ownerDocument;
        this.panel = doc.createElement('div');
        this.panel.className = 'flash-search-panel';
        this.textEl = doc.createElement('span');
        this.textEl.className = 'flash-search-text';
        this.cursorEl = doc.createElement('span');
        this.cursorEl.className = 'flash-search-cursor';
        this.cursorEl.textContent = '|';
        this.panel.appendChild(this.textEl);
        this.panel.appendChild(this.cursorEl);
        container.appendChild(this.panel);
        this.update('');
    }
    /**
     * Update displayed search text.
     * @param text - The current search string to display
     */
    update(text) {
        if (!this.textEl)
            return;
        this.textEl.textContent = text || '';
    }
    /**
     * Remove panel from DOM and clean up references.
     */
    destroy() {
        if (this.panel && this.panel.parentElement) {
            this.panel.parentElement.removeChild(this.panel);
        }
        this.panel = null;
        this.textEl = null;
        this.cursorEl = null;
    }
}

/**
 * Main controller for flash.nvim-style Flash mode.
 * Manages search state, keyboard handling, and match updates.
 */
/**
 * Controls the Flash mode lifecycle and interaction.
 */
class FlashController {
    constructor(plugin, view, editor, settings, onJump, onDecorationUpdate, onComplete) {
        this.plugin = plugin;
        this.view = view;
        this.editor = editor;
        this.settings = settings;
        this.searchString = '';
        this.isActive = false;
        this.isDeactivating = false;
        this.matches = [];
        this.keydownHandler = null;
        this.clickHandler = null;
        this.focusoutHandler = null;
        this.editorDocument = editor.dom.ownerDocument;
        this.outsidePointerHandler = null;
        this.editorRemovalObserver = null;
        this.matchedPrefix = '';
        this.prefixShiftHeld = false; // Track shift state for prefix key (two-letter labels)
        this.lastShiftKey = false; // Track shift state of last key press for auto-jump
        this.searchPanel = null;
        this.onDecorationUpdate = null;
        this.onJump = null;
        this.onComplete = null;
        this.documentKeydownHandler = null;
        this.detector = new FlashMatchDetector(editor, settings);
        this.onJump = onJump || null;
        this.onDecorationUpdate = onDecorationUpdate || null;
        this.onComplete = onComplete || null;
    }
    /**
     * Activate Flash mode.
     */
    activate({ captureKeys = true, showSearch = true } = {}) {
        this.isActive = true;
        this.searchString = '';
        this.matches = [];
        this.matchedPrefix = '';
        this.prefixShiftHeld = false;
        this.lastShiftKey = false;
        this.applyDimming();
        if (showSearch) this.createSearchPanel();
        if (captureKeys) this.registerKeyHandler();
        this.registerClickHandler();
        this.registerFocusLossHandler();
    }
    /**
     * Create and display the search panel.
     */
    createSearchPanel() {
        var _a;
        if ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl) {
            this.searchPanel = new FlashSearchPanel();
            this.searchPanel.create(this.view.contentEl);
        }
    }
    /**
     * Destroy the search panel.
     */
    destroySearchPanel() {
        if (this.searchPanel) {
            this.searchPanel.destroy();
            this.searchPanel = null;
        }
    }
    /**
     * Deactivate Flash mode and clean up.
     * Has re-entry guard to prevent circular calls from onComplete -> removePopovers -> deactivate.
     */
    deactivate() {
        var _a;
        if (this.isDeactivating) {
            return;
        }
        this.isDeactivating = true;
        this.isActive = false;
        this.searchString = '';
        this.matches = [];
        this.matchedPrefix = '';
        this.prefixShiftHeld = false;
        this.lastShiftKey = false;
        // Release input and session ownership before touching CodeMirror. Canvas
        // may already have destroyed the editor, so rendering must not block cleanup.
        const cleanupSteps = [
            () => this.unregisterKeyHandler(),
            () => this.unregisterClickHandler(),
            () => this.unregisterFocusLossHandler(),
            () => this.removeDimming(),
            () => this.destroySearchPanel(),
            () => { if (this.onComplete) this.onComplete(); },
            () => this.notifyDecorationUpdate()
        ];
        try {
            for (const cleanup of cleanupSteps) {
                try { cleanup(); }
                catch (error) { console.warn('Flash cleanup:', error); }
            }
        }
        finally {
            this.isDeactivating = false;
        }
    }
    /**
     * Get current search string.
     */
    getSearchString() {
        return this.searchString;
    }
    /**
     * Check if Flash mode is active.
     */
    isActivated() {
        return this.isActive;
    }
    /**
     * Get current matches.
     */
    getMatches() {
        return this.matches;
    }
    /**
     * Handle a key event (exposed for testing).
     */
    handleKeyForTest(key, shiftKey = false) {
        this.handleKeyDown(key, shiftKey);
    }
    /**
     * Process a key press with shift state tracking.
     */
    handleKeyDown(key, shiftKey) {
        // Store shift state for potential auto-jump in updateMatches
        this.lastShiftKey = shiftKey;
        // Handle escape - deactivate (before modifier check since Escape is in modifier list)
        if (key === 'Escape') {
            this.deactivate();
            return;
        }
        // Handle backspace - remove last character (before modifier check)
        if (key === 'Backspace') {
            if (this.matchedPrefix) {
                // Clear prefix filter if we're in label selection mode
                this.matchedPrefix = '';
                this.prefixShiftHeld = false;
                this.updateMatches();
            }
            else if (this.searchString.length > 0) {
                this.searchString = this.searchString.slice(0, -1);
                this.updateMatches();
            }
            return;
        }
        // Handle Tab - may cancel (treat as deactivate)
        if (key === 'Tab') {
            this.deactivate();
            return;
        }
        // Ignore modifier keys (Shift, Control, Alt, Meta, etc.)
        if (isModifierKey(key)) {
            return;
        }
        // Add to search string for printable characters
        if (this.isPrintable(key)) {
            // Normalize key for Cyrillic keyboard support
            const normalizedKey = normalizeKeypress(key);
            // Check if we're past minimum characters and have matches (label selection mode)
            if (this.searchString.length >= this.settings.flashCharacterCount && this.matches.length > 0) {
                // Check if we have a prefix filter active (user already typed first letter of two-letter label)
                if (this.matchedPrefix) {
                    // Look for a two-letter match
                    // Second letter can be typed in any case since prefix mode already indicates label intent
                    const fullLabel = this.matchedPrefix + normalizedKey.toLowerCase();
                    const match = this.matches.find(m => m.letter === fullLabel);
                    if (match) {
                        // Use capital position if EITHER key was shifted (prefix or this key)
                        const useCapital = this.prefixShiftHeld || shiftKey;
                        this.jumpToMatch(match, useCapital);
                        return;
                    }
                    // If no match with prefix, clear prefix and continue with search
                    this.matchedPrefix = '';
                    this.prefixShiftHeld = false;
                    // Fall through to add to search
                }
                else {
                    // First, check if adding this character would still produce matches
                    // Prioritize search extension over label selection for better UX
                    const potentialSearch = this.searchString + key;
                    const potentialMatches = this.detector.findMatches(potentialSearch);
                    if (potentialMatches.length > 0) {
                        // There are matches with extended search - add to search string
                        this.searchString = potentialSearch;
                        this.matches = potentialMatches;
                        // Auto-jump when exactly one match remains (if enabled in settings)
                        if (this.matches.length === 1 && this.settings.jumpToLinkIfOneLinkOnly) {
                            const match = this.matches[0];
                            // Auto-jump uses current shift state
                            this.jumpToMatch(match, shiftKey);
                            return; // Exit early, jumpToMatch calls deactivate()
                        }
                        this.notifyDecorationUpdate();
                        return;
                    }
                    // No matches if we extend search - check if this is a label selection
                    const lowerKey = normalizedKey.toLowerCase();
                    // Check for single-letter label match
                    const exactMatch = this.matches.find(m => m.letter === lowerKey);
                    if (exactMatch) {
                        // Single-letter label - use current shift state
                        this.jumpToMatch(exactMatch, shiftKey);
                        return;
                    }
                    // Check for prefix match (two-letter labels starting with this key)
                    const prefixMatches = this.matches.filter(m => m.letter.length === 2 && m.letter[0] === lowerKey);
                    if (prefixMatches.length > 0) {
                        // Enter prefix mode - filter to just these matches
                        // Store shift state for this key (first of two-letter label)
                        this.matchedPrefix = lowerKey;
                        this.prefixShiftHeld = shiftKey;
                        this.matches = prefixMatches;
                        this.notifyDecorationUpdate();
                        return;
                    }
                    // Not a label and no matches - still add to search (will result in empty matches)
                    this.searchString = potentialSearch;
                    this.matches = [];
                    this.notifyDecorationUpdate();
                    return;
                }
            }
            // Add character to search string
            this.searchString += key;
            this.updateMatches();
        }
    }
    /**
     * Check if a key is a printable character.
     */
    isPrintable(key) {
        // Single character that's not a control character
        return key.length === 1;
    }
    /**
     * Update matches based on current search string.
     */
    updateMatches() {
        // Clear matches if below minimum character count
        if (this.searchString.length < this.settings.flashCharacterCount) {
            this.matches = [];
            this.notifyDecorationUpdate();
            return;
        }
        // Find new matches
        this.matches = this.detector.findMatches(this.searchString);
        // Auto-jump when exactly one match remains (if enabled in settings)
        if (this.matches.length === 1 && this.settings.jumpToLinkIfOneLinkOnly) {
            const match = this.matches[0];
            // Use lastShiftKey for auto-jump triggered by search
            this.jumpToMatch(match, this.lastShiftKey);
            return; // Exit early, jumpToMatch calls deactivate()
        }
        this.notifyDecorationUpdate();
    }
    /**
     * Notify decoration callback of match changes and update search panel.
     */
    notifyDecorationUpdate() {
        var _a;
        // Update search panel with current search string
        (_a = this.searchPanel) === null || _a === void 0 ? void 0 : _a.update(this.searchString);
        if (this.onDecorationUpdate) {
            this.onDecorationUpdate(this.matches, this.searchString.length, this.matchedPrefix);
        }
    }
    /**
     * Jump to a matched position.
     * Calculates final cursor position based on flashJumpPosition setting.
     * @param match The match to jump to
     * @param useCapital Whether to use the capital (uppercase) jump position setting
     */
    jumpToMatch(match, useCapital = false) {
        const jumpPosition = this.calculateJumpPosition(match, useCapital);
        // If we have a callback, use it for the jump
        if (this.onJump) {
            this.onJump(jumpPosition);
        }
        else {
            // Fallback: Move cursor to match position directly
            this.editor.dispatch({
                selection: { anchor: jumpPosition }
            });
        }
        // Deactivate after jump
        this.deactivate();
    }
    /**
     * Calculate the final jump position based on the setting.
     * @param match The match to calculate position for
     * @param useCapital Whether to use the capital (uppercase) jump position setting
     */
    calculateJumpPosition(match, useCapital = false) {
        const setting = useCapital
            ? this.settings.flashJumpPositionCapital
            : this.settings.flashJumpPosition;
        const matchStart = match.index;
        const matchEnd = match.index + match.matchLength;
        switch (setting) {
            case 'match-start':
                return matchStart;
            case 'match-end':
                return matchEnd - 1;
            case 'after-match-end':
                return matchEnd;
            case 'word-start':
                return this.findWordStart(matchStart);
            case 'word-end':
                return this.findWordEnd(matchEnd);
            case 'after-word-end':
                return this.findWordEnd(matchEnd) + 1;
            default:
                return matchStart;
        }
    }
    /**
     * Find the start of the word containing or before the given position.
     * Uses Unicode word boundaries.
     * Uses sliceString for efficiency (avoids converting entire document to string).
     */
    findWordStart(pos) {
        const doc = this.editor.state.doc;
        // Use a reasonable buffer size for word boundary search (most words < 100 chars)
        const bufferSize = 100;
        const searchStart = Math.max(0, pos - bufferSize);
        const content = doc.sliceString(searchStart, pos);
        // Search backwards for a non-word character
        let offset = content.length;
        while (offset > 0) {
            const char = content[offset - 1];
            // Unicode word character pattern: letters, numbers, underscore
            if (!/[\p{L}\p{N}_]/u.test(char)) {
                break;
            }
            offset--;
        }
        return searchStart + offset;
    }
    /**
     * Find the end of the word containing or after the given position.
     * Uses Unicode word boundaries.
     * Uses sliceString for efficiency (avoids converting entire document to string).
     */
    findWordEnd(pos) {
        const doc = this.editor.state.doc;
        const docLen = doc.length;
        // Use a reasonable buffer size for word boundary search (most words < 100 chars)
        const bufferSize = 100;
        const searchEnd = Math.min(docLen, pos + bufferSize);
        const content = doc.sliceString(pos, searchEnd);
        // Search forwards for a non-word character
        let offset = 0;
        while (offset < content.length) {
            const char = content[offset];
            // Unicode word character pattern: letters, numbers, underscore
            if (!/[\p{L}\p{N}_]/u.test(char)) {
                break;
            }
            offset++;
        }
        return pos + offset;
    }
    /**
     * Apply dimming class to content element and editor DOM.
     * Targets both view.contentEl (markdown) and editor.dom (.cm-editor, works everywhere including canvas).
     */
    applyDimming() {
        var _a, _b;
        if ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl) {
            this.view.contentEl.classList.add('flash-active');
        }
        // Always apply directly to the CM6 editor element (.cm-editor).
        // This guarantees the CSS dimming rules reach the editor text
        // regardless of DOM structure (markdown view, canvas card, popover, etc.)
        if ((_b = this.editor) === null || _b === void 0 ? void 0 : _b.dom) {
            this.editor.dom.classList.add('flash-active');
        }
    }
    /**
     * Remove dimming class from content element and editor DOM.
     */
    removeDimming() {
        var _a, _b;
        if ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl) {
            this.view.contentEl.classList.remove('flash-active');
        }
        if ((_b = this.editor) === null || _b === void 0 ? void 0 : _b.dom) {
            this.editor.dom.classList.remove('flash-active');
        }
    }
    /**
     * Register keyboard event handler.
     */
    registerKeyHandler() {
        var _a, _b;
        this.keydownHandler = (event) => {
            if (!this.isActive) return;
            const eventTarget = event.target;
            const editorDom = this.editor === null || this.editor === void 0 ? void 0 : this.editor.dom;
            const inEditor = !!(editorDom && eventTarget && editorDom.contains(eventTarget));
            // The document listener is the final cancellation path. Focus can move
            // away from the editor while Flash is rendering/updating its results,
            // so always accept Escape for an active session. Keep every other key
            // scoped to the editor/view to avoid swallowing unrelated input.
            // Ctrl+[ is Vim's canonical Escape equivalent. Check both key and
            // physical code so it remains reliable across keyboard layouts.
            const isCtrlBracket = event.ctrlKey && !event.metaKey && !event.altKey &&
                (event.key === '[' || event.code === 'BracketLeft');
            const isCancel = event.key === 'Escape' || isCtrlBracket;
            // A Canvas view contains many cards. Never capture a key meant for
            // another card or a replacement editor (including its Vim activation).
            if (!editorDom.isConnected || (!isCancel && !inEditor)) {
                this.deactivate();
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            this.handleKeyDown(isCancel ? 'Escape' : event.key, event.shiftKey);
        };
        if ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl) {
            this.view.contentEl.addEventListener('keydown', this.keydownHandler, { capture: true });
        }
        if ((_b = this.editor) === null || _b === void 0 ? void 0 : _b.dom) {
            this.editor.dom.addEventListener('keydown', this.keydownHandler, { capture: true });
        }
        this.documentKeydownHandler = this.keydownHandler;
        this.editorDocument.addEventListener('keydown', this.documentKeydownHandler, { capture: true });
    }
    /**
     * Unregister keyboard event handler.
     */
    unregisterKeyHandler() {
        var _a, _b;
        if (this.keydownHandler && ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl)) {
            this.view.contentEl.removeEventListener('keydown', this.keydownHandler, { capture: true });
        }
        if (this.keydownHandler && ((_b = this.editor) === null || _b === void 0 ? void 0 : _b.dom)) {
            this.editor.dom.removeEventListener('keydown', this.keydownHandler, { capture: true });
        }
        if (this.documentKeydownHandler) {
            this.editorDocument.removeEventListener('keydown', this.documentKeydownHandler, { capture: true });
            this.documentKeydownHandler = null;
        }
        this.keydownHandler = null;
    }
    /**
     * Register click event handler to exit Flash mode on click.
     */
    registerClickHandler() {
        var _a;
        this.clickHandler = (event) => {
            // Any click while Flash is active should exit the mode
            this.deactivate();
        };
        if ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl) {
            this.view.contentEl.addEventListener('click', this.clickHandler, { capture: true });
        }
    }
    /**
     * Unregister click event handler.
     */
    unregisterClickHandler() {
        var _a;
        if (this.clickHandler && ((_a = this.view) === null || _a === void 0 ? void 0 : _a.contentEl)) {
            this.view.contentEl.removeEventListener('click', this.clickHandler, { capture: true });
            this.clickHandler = null;
        }
    }
    /**
     * Exit Flash when its editor loses focus.
     * Canvas can remove an editor from Live Preview without producing a click
     * inside the view, which would otherwise leave the plugin permanently active.
     */
    registerFocusLossHandler() {
        var _a;
        const editorDom = (_a = this.editor) === null || _a === void 0 ? void 0 : _a.dom;
        if (!editorDom) {
            return;
        }
        this.focusoutHandler = () => {
            var _a;
            const editorDocument = editorDom.ownerDocument;
            const editorWindow = (_a = editorDocument.defaultView) !== null && _a !== void 0 ? _a : window;
            // Let focus settle so movement between elements inside the same
            // CodeMirror editor does not cancel the session.
            editorWindow.setTimeout(() => {
                const activeElement = editorDocument.activeElement;
                if (this.isActive && (!activeElement || !editorDom.contains(activeElement))) {
                    this.deactivate();
                }
            }, 0);
        };
        editorDom.addEventListener('focusout', this.focusoutHandler, { capture: true });
        this.outsidePointerHandler = (event) => {
            if (!editorDom.contains(event.target)) this.deactivate();
        };
        this.editorDocument.addEventListener('pointerdown', this.outsidePointerHandler, true);
        // Removing a focused Canvas editor does not reliably emit focusout.
        const Observer = this.editorDocument.defaultView.MutationObserver;
        this.editorRemovalObserver = new Observer(() => {
            if (!editorDom.isConnected) this.deactivate();
        });
        this.editorRemovalObserver.observe(this.editorDocument.body, { childList: true, subtree: true });
    }
    /**
     * Remove the Canvas/editor focus listener.
     */
    unregisterFocusLossHandler() {
        var _a;
        const editorDom = (_a = this.editor) === null || _a === void 0 ? void 0 : _a.dom;
        if (this.focusoutHandler && editorDom) {
            editorDom.removeEventListener('focusout', this.focusoutHandler, { capture: true });
        }
        this.focusoutHandler = null;
        if (this.outsidePointerHandler) {
            this.editorDocument.removeEventListener('pointerdown', this.outsidePointerHandler, true);
            this.outsidePointerHandler = null;
        }
        if (this.editorRemovalObserver) {
            this.editorRemovalObserver.disconnect();
            this.editorRemovalObserver = null;
        }
    }
}

/**
 * CM6 Widget for rendering Flash jump labels.
 * Labels overlay the first matched character and inherit font from source.
 */
/**
 * Widget that renders a Flash label at a specific position.
 * Supports font inheritance and matched state styling.
 */
class FlashLabelWidget extends view.WidgetType {
    constructor(label, matchedKey, fontInfo, labelBackground, labelColor) {
        super();
        this.label = label;
        this.matchedKey = matchedKey;
        this.fontInfo = fontInfo;
        this.labelBackground = labelBackground;
        this.labelColor = labelColor;
    }
    /**
     * Compares widgets for equality to optimize re-rendering.
     * Only compares label and matchedKey - fontInfo changes trigger re-render anyway.
     */
    eq(other) {
        return other.label === this.label &&
            other.matchedKey === this.matchedKey &&
            other.labelBackground === this.labelBackground &&
            other.labelColor === this.labelColor;
    }
    /**
     * Creates the DOM element for the label.
     */
    toDOM(editorView) {
        // Canvas editors may belong to a different document/style context than
        // the main workspace. Create the widget in its editor's document and
        // apply configured colors inline so theme rules cannot replace them.
        const editorDocument = editorView.dom.ownerDocument;
        const wrapper = editorDocument.createElement('span');
        wrapper.className = 'flash-label';
        wrapper.textContent = this.label;
        wrapper.style.setProperty('background-color', this.labelBackground, 'important');
        wrapper.style.setProperty('color', this.labelColor, 'important');
        // Apply inherited font styles
        if (this.fontInfo.fontFamily) {
            wrapper.style.fontFamily = this.fontInfo.fontFamily;
        }
        if (this.fontInfo.fontSize) {
            wrapper.style.fontSize = this.fontInfo.fontSize;
        }
        // Note: fontWeight is not inherited - labels always use bold for visibility
        // Add matched class if prefix matches
        if (this.matchedKey &&
            this.label.toUpperCase().startsWith(this.matchedKey.toUpperCase())) {
            wrapper.classList.add('matched');
        }
        return wrapper;
    }
    /**
     * Allow events to propagate through the widget.
     */
    ignoreEvent() {
        return false;
    }
}

/**
 * CM6 ViewPlugin for Flash mode decorations.
 * Manages both mark decorations (highlighting) and widget decorations (labels).
 */
/**
 * Plugin that manages Flash decorations in CodeMirror 6.
 * Creates mark decorations for highlighting matched text and
 * widget decorations for jump labels at the start of matches.
 */
class FlashWidgetPlugin {
    constructor(view$1, settings) {
        this.view = view$1;
        this.settings = settings;
        this.decorations = view.Decoration.none;
        this.matches = [];
        this.searchLength = 0;
        this.matchedKey = '';
    }
    /**
     * Set matches to display and build decorations.
     * @param matches Array of Flash matches with positions and labels
     * @param searchLength Length of the search string (for highlight range)
     */
    setMatches(matches, searchLength) {
        this.matches = matches;
        this.searchLength = searchLength;
        this.matchedKey = '';
        this.buildDecorations();
    }
    /**
     * Filter matches by first character of label (for two-key labels).
     * Updates matchedKey to show which prefix was matched.
     * @param key The key that was pressed (first char of two-char label)
     */
    filterByKey(key) {
        this.matchedKey = key;
        this.matches = this.matches.filter(m => m.letter.length > 1 &&
            m.letter[0].toUpperCase() === key.toUpperCase());
        this.buildDecorations();
    }
    /**
     * Clear all decorations and reset state.
     */
    clear() {
        this.matches = [];
        this.matchedKey = '';
        this.decorations = view.Decoration.none;
    }
    /**
     * Build decoration set from current matches.
     * Creates both highlight marks and label widgets.
     * Uses mark decorations to preserve existing formatting (inline code, bold, etc.)
     */
    buildDecorations() {
        const decorations = [];
        // Use settings directly rather than reading CSS variables from the main
        // document. Canvas editors can live in a separate styling context.
        const highlightColor = this.settings.flashMatchHighlight || '#F47D1A';
        const labelBackground = this.settings.flashLabelBackground || '#F47D1A';
        const labelColor = this.settings.flashLabelColor || '#000000';
        for (const match of this.matches) {
            // 1. Highlight decoration - use mark to preserve existing formatting
            // Inline colors also work in Canvas editors with a separate styling context.
            decorations.push({
                from: match.index,
                to: match.index + this.searchLength,
                value: view.Decoration.mark({
                    class: 'flash-highlight',
                    inclusiveStart: true,
                    attributes: { style: `color: ${highlightColor} !important; background-color: color-mix(in srgb, ${highlightColor} 25%, transparent) !important;` }
                })
            });
            // Keep the zero-width widget and the first matched character in
            // the same inline box, including at a soft-wrap boundary.
            const firstCodePoint = this.view.state.doc.sliceString(match.index, match.index + 2).codePointAt(0);
            decorations.push({
                from: match.index,
                to: match.index + (firstCodePoint > 0xffff ? 2 : 1),
                value: view.Decoration.mark({ class: 'flash-label-anchor', inclusiveStart: true })
            });
            const fontInfo = this.getFontInfo(match.index);
            decorations.push({
                from: match.index,
                to: match.index,
                value: view.Decoration.widget({
                    widget: new FlashLabelWidget(match.letter, this.matchedKey, fontInfo, labelBackground, labelColor),
                    side: 1
                })
            });
        }
        // The mark and widget start together, so CodeMirror also sorts by side.
        this.decorations = view.Decoration.set(decorations.map(d => d.value.range(d.from, d.to)), true);
    }
    /**
     * Get font information from the element at a specific position.
     * Uses domAtPos() for accurate font inheritance instead of coordsAtPos().
     * @param index Document position to get font from
     */
    getFontInfo(index) {
        if (!this.settings.flashInheritFont) {
            return { fontFamily: 'inherit', fontSize: 'inherit', fontWeight: 'bold' };
        }
        try {
            const domPos = this.view.domAtPos(index);
            let element = null;
            if (domPos.node instanceof Element) {
                element = domPos.node;
            }
            else if (domPos.node.parentElement) {
                element = domPos.node.parentElement;
            }
            if (element) {
                const style = window.getComputedStyle(element);
                return {
                    fontFamily: style.fontFamily,
                    fontSize: style.fontSize,
                    fontWeight: 'bold' // Always bold for visibility
                };
            }
        }
        catch (e) {
            // domAtPos can throw if position is invalid
        }
        return { fontFamily: 'inherit', fontSize: 'inherit', fontWeight: 'bold' };
    }
    /**
     * Handle view updates (e.g., document changes).
     * Rebuilds decorations if document changed.
     */
    update(update) {
        if (update.docChanged) this.clear();
    }
}

var VIEW_MODE;
(function (VIEW_MODE) {
    VIEW_MODE[VIEW_MODE["SOURCE"] = 0] = "SOURCE";
    VIEW_MODE[VIEW_MODE["PREVIEW"] = 1] = "PREVIEW";
    VIEW_MODE[VIEW_MODE["LEGACY"] = 2] = "LEGACY";
    VIEW_MODE[VIEW_MODE["LIVE_PREVIEW"] = 3] = "LIVE_PREVIEW";
})(VIEW_MODE || (VIEW_MODE = {}));

function updateFlashWidget(widget, matches, length, prefix) {
    if (!widget) return;
    if (!matches.length) {
        widget.clear();
        return;
    }
    widget.setMatches(matches, length);
    if (prefix) widget.filterByKey(prefix);
}

function regexJumpPosition(hint, settings, shiftKey) {
    const position = shiftKey ? settings.jumpAnywhereJumpPositionCapital : settings.jumpAnywhereJumpPosition;
    if (position === 'last-char') return hint.index + hint.linkText.length - 1;
    if (position === 'after-last-char') return hint.index + hint.linkText.length;
    return hint.index;
}

function createHintSelector(hints) {
    const byLabel = new Map(hints.map(hint => [hint.letter.toUpperCase(), hint]));
    const prefixes = new Set([...byLabel.keys()].filter(label => label.length > 1).map(label => label[0]));
    let prefix = '';
    let prefixShift = false;
    return (key, shiftKey) => {
        const label = convertToLatin(key).toUpperCase();
        const hint = byLabel.get(prefix + label);
        if (!prefix && !hint && prefixes.has(label)) {
            prefix = label;
            prefixShift = shiftKey;
            return { prefix };
        }
        return { hint, shiftKey: prefixShift || shiftKey };
    };
}

class FlashPlugin extends obsidian.Plugin {
    constructor() {
        super(...arguments);
        this.isLinkHintActive = false;
        this.currentCursor = {};
        this.cursorBeforeJump = {};
        this.clickHandler = null;
        this.keyDownHandler = null;
        this.currentLinkHintHtmlElements = undefined;
        this.flashController = null;
        this.legacyFlashHandler = null;
        this.legacyFlashContentEl = null;
        this.legacyFlashContainer = null;
        this.fieldEditors = new Map();
        this.fieldSession = null;
        this.fieldConnection = null;
        /*
        *  caseSensitive is only for flash mode and shall not affect jumpToAnywhere, so it is true
        *  by default. lettersOverride allows using different alphabet (e.g., Cyrillic) for labels.
        */
        this.handleJumpToRegex = (stringToSearch, caseSensitive = true, lettersOverride) => {
            const { settings: { letters: defaultLetters, jumpToAnywhereRegex } } = this;
            const letters = lettersOverride || defaultLetters;
            const whatToLookAt = stringToSearch || jumpToAnywhereRegex;
            const { mode } = this;
            switch (mode) {
                case VIEW_MODE.SOURCE:
                    this.handleMarkdownRegex(letters, whatToLookAt, caseSensitive);
                    break;
                case VIEW_MODE.LIVE_PREVIEW:
                    this.handleMarkdownRegex(letters, whatToLookAt, caseSensitive);
                    break;
                case VIEW_MODE.PREVIEW:
                    new obsidian.Notice('Regex jump is not supported in Preview mode. Switch to Edit mode.');
                    break;
                case VIEW_MODE.LEGACY:
                    const cmEditor = this.cmEditor;
                    const links = new LegacyRegexProcessor(cmEditor, whatToLookAt, letters, caseSensitive).init();
                    this.handleActions(links);
                    break;
            }
        };
        this.handleMarkdownRegex = (letters, whatToLookAt, caseSensitive) => {
            const cm6Editor = this.cmEditor;
            const livePreviewLinks = new SourceRegexProcessor(cm6Editor, letters, whatToLookAt, caseSensitive).init();
            cm6Editor.plugin(this.markViewPlugin)?.setLinks(livePreviewLinks);
            this.refreshEditorView(cm6Editor);
            this.handleActions(livePreviewLinks);
        };
    }
    onload() {
        this.unloaded = false;
        return __awaiter(this, void 0, void 0, function* () {
            this.settings = (yield this.loadData()) || new Settings();
            // Migrate old default regex to Unicode-aware version
            const OLD_DEFAULT_REGEX = '\b\w{3,}\b';
            const NEW_DEFAULT_REGEX = '(?<![\p{L}\p{N}_])[\p{L}\p{N}]{3,}(?![\p{L}\p{N}_])';
            if (this.settings.jumpToAnywhereRegex === OLD_DEFAULT_REGEX) {
                this.settings.jumpToAnywhereRegex = NEW_DEFAULT_REGEX;
                yield this.saveData(this.settings);
            }
            // Migrate old flashJumpToStartOfWord boolean to new flashJumpPosition enum
            if (this.settings.flashJumpToStartOfWord !== undefined) {
                if (this.settings.flashJumpToStartOfWord === true) {
                    this.settings.flashJumpPosition = 'word-start';
                }
                else {
                    this.settings.flashJumpPosition = 'match-start';
                }
                delete this.settings.flashJumpToStartOfWord;
                yield this.saveData(this.settings);
            }
            if (this.unloaded) return;
            // Apply flash visual settings as CSS custom properties
            this.applyFlashStyles();
            this.addSettingTab(new FlashSettingsTab(this.app, this));
            const markViewPlugin = this.markViewPlugin = view.ViewPlugin.fromClass(WidgetPlugin, {
                decorations: v => v.decorations
            });
            // Create a closure to capture 'this' for settings access
            const plugin = this;
            const FlashPluginClass = class extends FlashWidgetPlugin {
                constructor(view) {
                    super(view, plugin.settings);
                }
            };
            const flashViewPlugin = this.flashViewPlugin = view.ViewPlugin.fromClass(FlashPluginClass, {
                decorations: v => v.decorations
            });
            this.registerEditorExtension([markViewPlugin, flashViewPlugin]);
            this.connectCanvasFilter(this.app.plugins?.getPlugin?.('canvas-tag-studio-local')?.flashFields);
            this.watchForSelectionChange();
            this.addCommand({
                id: "activate-flash-anywhere",
                name: "Flash: Jump to Anywhere",
                callback: this.action.bind(this, 'regexp'),
                hotkeys: [{ modifiers: ["Ctrl"], key: ";" }],
            });
            this.addCommand({
                id: "activate-flash-mode",
                name: "Flash: Flash Mode",
                callback: this.action.bind(this, 'flash'),
                hotkeys: [],
            });
            // Register native vim keybindings directly on the global CodeMirror Vim object.
            // This ensures mappings work in ALL CodeMirror editors (including canvas cards),
            // unlike obsidian-vimrc-support's obcommand which only works in MarkdownView.
            this.registerVimKeybindings();
        });
    }
    /**
     * Register vim keybindings for flash commands directly on the global CodeMirror Vim object.
     * This bypasses obsidian-vimrc-support entirely, ensuring canvas compatibility.
     */
    registerVimKeybindings() {
        const tryRegister = () => {
            if (this.unloaded) return true;
            var _a;
            const vimObject = (_a = window.CodeMirrorAdapter) === null || _a === void 0 ? void 0 : _a.Vim;
            if (!vimObject) {
                return false;
            }
            const flashPlugin = this;
            this.visualJump = createVisualJump(vimObject);
            // Define an action for flash mode
            vimObject.defineAction('flashActivate', (cm, actionArgs) => {
                flashPlugin.action('flash');
            });
            // Define an action for flash anywhere
            vimObject.defineAction('flashAnywhere', (cm, actionArgs) => {
                flashPlugin.action('regexp');
            });
            // Map 's' in normal mode to flash mode
            vimObject.mapCommand('s', 'action', 'flashActivate', undefined, { context: 'normal' });
            // Map 's' in visual mode to flash mode
            vimObject.mapCommand('s', 'action', 'flashActivate', undefined, { context: 'visual' });
            // Map '<Space>j' in normal mode to flash anywhere
            vimObject.mapCommand('<Space>j', 'action', 'flashAnywhere', undefined, { context: 'normal' });
            return true;
        };
        // Try immediately
        if (!tryRegister()) {
            // If CodeMirrorAdapter isn't ready yet, retry after workspace is ready
            this.app.workspace.onLayoutReady(() => {
                if (!tryRegister()) {
                    // Last resort: try again after a short delay
                    setTimeout(() => tryRegister(), 500);
                }
            });
        }
    }
    onunload() {
        this.unloaded = true;
        this.fieldConnection?.disconnect();
        this.fieldConnection = null;
        this.cleanupLegacyFlash();
        this.removePopovers();
        this.visualJump?.dispose();
        this.visualJump = null;
    }
    connectCanvasFilter(fields) {
        if (!fields || !this.markViewPlugin || this.unloaded || this.fieldConnection?.fields === fields) return;
        this.fieldConnection?.disconnect();
        const connection = { fields };
        this.fieldConnection = connection;
        connection.disconnect = fields.connect(
            editor => this.attachField(editor),
            () => { if (this.fieldConnection === connection) this.fieldConnection = null; }
        );
    }
    attachField(field) {
        const editor = { ...field, visualJump: createVisualJump(field.Vim) };
        const cmEditor = editor.view;
        const keys = createFieldKeys(
            editor,
            type => this.startField(editor, type),
            event => this.fieldSession?.editor === editor && this.fieldSession.handleKey(event)
        );
        editor.setExtensions([
            this.markViewPlugin,
            this.flashViewPlugin,
            state.EditorState.allowMultipleSelections.of(true),
            view.EditorView.updateListener.of(update => {
                if (!update.docChanged && !update.state.readOnly) return;
                keys.clearSpace();
                const session = this.fieldSession;
                if (session?.editor === editor) {
                    queueMicrotask(() => { if (this.fieldSession === session) session.controller.deactivate(); });
                }
            })
        ]);
        this.fieldEditors.set(cmEditor.dom, editor);
        return {
            handleKeyDown: keys.handleKeyDown,
            dispose: () => {
                keys.dispose();
                this.fieldEditors.delete(cmEditor.dom);
                if (this.fieldSession?.editor === editor) this.fieldSession.controller.deactivate();
                editor.setExtensions([]);
                editor.visualJump.dispose();
            }
        };
    }
    startField(editor, type) {
        const cmEditor = editor.view;
        if (!cmEditor.hasFocus || cmEditor.state.readOnly || this.fieldSession?.editor === editor) return;
        this.fieldSession?.controller.deactivate();
        if (this.isLinkHintActive) this.removePopovers();
        editor.closeCompletion?.();

        const settings = this.settings;
        const flashWidget = cmEditor.plugin(this.flashViewPlugin);
        const markWidget = cmEditor.plugin(this.markViewPlugin);
        const regex = type === 'regexp';
        const hints = regex
            ? new SourceRegexProcessor(cmEditor, settings.letters, settings.jumpToAnywhereRegex, true).init()
            : [];
        if (regex && !hints.length) return;

        const jump = index => {
            const position = Math.max(0, Math.min(cmEditor.state.doc.length, index));
            if (editor.visualJump.jump(editor.getAdapter(), cmEditor, position)) return;
            cmEditor.dispatch({ selection: state.EditorSelection.cursor(position), scrollIntoView: true });
            cmEditor.focus();
        };
        if (regex && hints.length === 1 && settings.jumpToLinkIfOneLinkOnly) {
            jump(regexJumpPosition(hints[0], settings, false));
            return;
        }

        const controller = new FlashController(this, { contentEl: cmEditor.dom }, cmEditor, settings, jump,
            (matches, length, prefix) => {
                if (regex) markWidget?.clean();
                else updateFlashWidget(flashWidget, matches, length, prefix);
                if (cmEditor.dom.isConnected) this.refreshEditorView(cmEditor);
            },
            () => { if (this.fieldSession?.controller === controller) this.fieldSession = null; });
        const chooseHint = regex && createHintSelector(hints);
        this.fieldSession = {
            editor,
            controller,
            handleKey: event => {
                const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
                if (isCancelKey(event) || key === 'Tab') {
                    controller.deactivate();
                } else if (key === 'Enter' || ctrlKey || altKey || metaKey || event.isComposing) {
                    return true;
                } else if (isModifierKey(key) && key !== 'Backspace') {
                    return false;
                } else if (!regex) {
                    controller.handleKeyDown(key, shiftKey);
                } else {
                    const choice = chooseHint(key, shiftKey);
                    if (choice.prefix) {
                        markWidget?.filterWithEventKey(choice.prefix);
                        this.refreshEditorView(cmEditor);
                    } else {
                        if (choice.hint) jump(regexJumpPosition(choice.hint, settings, choice.shiftKey));
                        controller.deactivate();
                    }
                }
                return true;
            }
        };
        if (regex) {
            markWidget?.setLinks(hints);
            this.refreshEditorView(cmEditor);
        }
        controller.activate({ captureKeys: false, showSearch: !regex });
    }
    getFocusedCM6Editor() {
        var _a, _b, _c;
        const activeElement = document.activeElement;
        const cmEditorElement = (_a = activeElement === null || activeElement === void 0 ? void 0 : activeElement.closest) === null || _a === void 0 ? void 0 : _a.call(activeElement, '.cm-editor');
        if (typeof view.EditorView.findFromDOM !== 'function') {
            return null;
        }
        if (cmEditorElement) {
            const focusedEditor = view.EditorView.findFromDOM(cmEditorElement);
            if (focusedEditor) {
                return focusedEditor;
            }
        }
        const activeLeafEditorElement = (_c = (_b = this.app.workspace
            .getMostRecentLeaf()) === null || _b === void 0 ? void 0 : _b.containerEl) === null || _c === void 0 ? void 0 : _c.querySelector('.cm-editor');
        if (activeLeafEditorElement) {
            return view.EditorView.findFromDOM(activeLeafEditorElement) || null;
        }
        return null;
    }
    normalizeCodeMirrorEditor(editorLike) {
        if (!editorLike) {
            return null;
        }
        let current = editorLike;
        let depth = 0;
        while (current && depth < 4) {
            if (typeof (current === null || current === void 0 ? void 0 : current.dispatch) === 'function' && current.state && current.dom) {
                return current;
            }
            if (typeof (current === null || current === void 0 ? void 0 : current.setCursor) === 'function' && typeof (current === null || current === void 0 ? void 0 : current.getDoc) === 'function') {
                return current;
            }
            current = current === null || current === void 0 ? void 0 : current.cm;
            depth++;
        }
        return editorLike;
    }
    refreshEditorView(editor) {
        if (editor instanceof view.EditorView) {
            editor.dispatch({
                annotations: state.Transaction.userEvent.of('flash-refresh')
            });
        }
    }
    getActiveEditorContext() {
        var _a, _b, _c, _d, _e;
        const markdownView = this.app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        if (markdownView) {
            const markdownCmEditor = this.normalizeCodeMirrorEditor((_a = markdownView.editor) === null || _a === void 0 ? void 0 : _a.cm);
            return {
                activeView: markdownView,
                currentView: markdownView.leaf.view,
                contentElement: markdownView.contentEl,
                editor: markdownView.editor,
                cmEditor: markdownCmEditor,
            };
        }
        const activeLeaf = this.app.workspace.getMostRecentLeaf();
        const activeView = activeLeaf === null || activeLeaf === void 0 ? void 0 : activeLeaf.view;
        const activeEditor = (_b = this.app.workspace.activeEditor) === null || _b === void 0 ? void 0 : _b.editor;
        const cmEditor = this.getFocusedCM6Editor() || this.normalizeCodeMirrorEditor(activeEditor === null || activeEditor === void 0 ? void 0 : activeEditor.cm);
        const contentElement = (activeView === null || activeView === void 0 ? void 0 : activeView.contentEl)
            || ((_c = cmEditor === null || cmEditor === void 0 ? void 0 : cmEditor.dom) === null || _c === void 0 ? void 0 : _c.closest('.workspace-leaf-content'))
            || ((_d = cmEditor === null || cmEditor === void 0 ? void 0 : cmEditor.dom) === null || _d === void 0 ? void 0 : _d.closest('.workspace-leaf'))
            || (activeLeaf === null || activeLeaf === void 0 ? void 0 : activeLeaf.containerEl)
            || ((_e = this.app.workspace.containerEl) !== null && _e !== void 0 ? _e : null);
        if (!(contentElement && cmEditor)) {
            return null;
        }
        return {
            activeView,
            currentView: activeView !== null && activeView !== void 0 ? activeView : {},
            contentElement,
            editor: activeEditor,
            cmEditor
        };
    }
    action(type, retried = false) {
        if (this.unloaded) return;
        for (const editor of this.fieldEditors.values()) {
            if (!editor.view.hasFocus) continue;
            this.startField(editor, type);
            return;
        }
        this.fieldSession?.controller.deactivate();
        const activeContext = this.getActiveEditorContext();
        if (this.isLinkHintActive) {
            const controller = this.flashController;
            const controllerDom = controller === null || controller === void 0 ? void 0 : controller.editor.dom;
            const controllerHasFocus = !!(controllerDom &&
                controllerDom.contains(controllerDom.ownerDocument.activeElement));
            const staleController = !controller ||
                (!controller.isActivated() ||
                    !(controllerDom === null || controllerDom === void 0 ? void 0 : controllerDom.isConnected) ||
                    !controllerHasFocus ||
                    (activeContext && controller.editor !== activeContext.cmEditor));
            if (!staleController) {
                return;
            }
            // Recover from a Canvas editor being removed or replaced before its
            // focus/click cleanup could run.
            if (controller) controller.deactivate();
            this.flashController = null;
            this.isLinkHintActive = false;
        }
        if (!activeContext) {
            // Command palette can briefly steal focus; retry once on next tick.
            if (!retried) {
                window.setTimeout(() => this.action(type, true), 0);
            }
            return;
        }
        const currentView = this.currentView = activeContext.currentView;
        const mode = this.mode = this.getMode(this.currentView, activeContext.cmEditor);
        this.contentElement = activeContext.contentElement;
        this.cursorBeforeJump = this.currentCursor;
        switch (mode) {
            case VIEW_MODE.LEGACY:
                this.cmEditor = (currentView === null || currentView === void 0 ? void 0 : currentView.sourceMode)
                    ? this.normalizeCodeMirrorEditor(currentView.sourceMode.cmEditor)
                    : activeContext.cmEditor;
                break;
            case VIEW_MODE.LIVE_PREVIEW:
            case VIEW_MODE.SOURCE:
                this.cmEditor = (currentView === null || currentView === void 0 ? void 0 : currentView.editor)
                    ? this.normalizeCodeMirrorEditor(currentView.editor.cm)
                    : activeContext.cmEditor;
                break;
        }
        switch (type) {
            case "regexp":
                this.handleJumpToRegex();
                return;
            case "flash":
                this.handleFlashJump();
                return;
        }
    }
    getMode(currentView, fallbackCmEditor) {
        var _a, _b;
        // @ts-ignore
        const isLegacy = this.app.vault.getConfig("legacyEditor");
        const state = (currentView && typeof (currentView === null || currentView === void 0 ? void 0 : currentView.getState) === 'function')
            ? currentView.getState()
            : null;
        if ((state === null || state === void 0 ? void 0 : state.mode) === 'preview') {
            return VIEW_MODE.PREVIEW;
        }
        else if (isLegacy && (state === null || state === void 0 ? void 0 : state.mode) === 'source') {
            return VIEW_MODE.LEGACY;
        }
        else if ((state === null || state === void 0 ? void 0 : state.mode) === 'source') {
            const cmEditor = (_a = currentView === null || currentView === void 0 ? void 0 : currentView.editor) === null || _a === void 0 ? void 0 : _a.cm;
            const isLivePreview = cmEditor === null || cmEditor === void 0 ? void 0 : cmEditor.state.field(obsidian.editorLivePreviewField, false);
            if (isLivePreview)
                return VIEW_MODE.LIVE_PREVIEW;
            return VIEW_MODE.SOURCE;
        }
        if (fallbackCmEditor instanceof view.EditorView) {
            const isLivePreview = (_b = fallbackCmEditor.state) === null || _b === void 0 ? void 0 : _b.field(obsidian.editorLivePreviewField, false);
            if (isLivePreview) {
                return VIEW_MODE.LIVE_PREVIEW;
            }
            return VIEW_MODE.SOURCE;
        }
        // Fallback to source mode if no mode matches
        return VIEW_MODE.SOURCE;
    }
    /**
     * Handle Flash mode using the new controller-based architecture.
     * Provides incremental search with visual highlights and labels.
     */
    handleFlashJump() {
        const activeView = this.app.workspace.getActiveViewOfType(obsidian.MarkdownView) || this.currentView;
        const hostView = (activeView === null || activeView === void 0 ? void 0 : activeView.contentEl)
            ? activeView
            : { contentEl: this.contentElement };
        if (!hostView.contentEl) {
            return;
        }
        const cmEditor = this.cmEditor;
        if (!cmEditor) {
            return;
        }
        // Get the flash widget plugin instance for decoration updates
        const flashWidget = typeof (cmEditor === null || cmEditor === void 0 ? void 0 : cmEditor.plugin) === 'function'
            ? cmEditor.plugin(this.flashViewPlugin)
            : null;
        // Decoration update callback - updates CM6 decorations when matches change
        const onDecorationUpdate = (matches, searchLength, matchedPrefix) => {
            if (!flashWidget) {
                return;
            }
            updateFlashWidget(flashWidget, matches, searchLength, matchedPrefix);
            if (cmEditor.dom.isConnected) this.refreshEditorView(cmEditor);
        };
        // Jump callback - moves cursor to the match position
        const onJump = (index) => {
            this.jumpToPosition(activeView, index);
        };
        // Complete callback - resets isLinkHintActive when Flash finishes
        // Clear controller reference BEFORE calling removePopovers to prevent circular call
        const onComplete = () => {
            if (this.flashController === controller) {
                this.flashController = null;
                this.isLinkHintActive = false;
            }
        };
        // Create and activate the flash controller
        const controller = this.flashController = new FlashController(this, hostView, cmEditor, this.settings, onJump, onDecorationUpdate, onComplete);
        this.flashController.activate();
        this.isLinkHintActive = true;
    }
    /**
     * Clean up legacy Flash event listeners.
     * Called when unloading plugin, switching views, or activating a new mode.
     */
    cleanupLegacyFlash() {
        if (this.legacyFlashHandler && this.legacyFlashContentEl) {
            this.legacyFlashContentEl.removeEventListener("keydown", this.legacyFlashHandler, { capture: true });
        }
        if (this.legacyFlashContainer) {
            this.legacyFlashContainer.classList.remove('flash-active');
        }
        this.legacyFlashHandler = null;
        this.legacyFlashContentEl = null;
        this.legacyFlashContainer = null;
    }
    /**
     * Legacy Flash implementation for fallback.
     * Used when widget plugin is not available (e.g., CM5).
     */
    handleFlashJumpLegacy() {
        // Clean up any existing legacy Flash listener before starting a new one
        this.cleanupLegacyFlash();
        const activeView = this.app.workspace.getActiveViewOfType(obsidian.MarkdownView) || this.currentView;
        if (!activeView) {
            return;
        }
        const { contentEl } = activeView;
        if (!contentEl) {
            return;
        }
        // this element doesn't exist in cm5/has a different class, so flash will not work in cm5
        const contentContainer = contentEl.getElementsByClassName("cm-contentContainer")[0];
        if (!contentContainer) {
            return;
        }
        // Store references for cleanup
        this.legacyFlashContentEl = contentEl;
        this.legacyFlashContainer = contentContainer;
        // Add class to gray out all text (headers, links, etc.)
        contentContainer.classList.add('flash-active');
        const keyArray = [];
        const grabKey = (event) => {
            event.preventDefault();
            // handle Escape to reject the mode
            if (event.key === 'Escape') {
                this.cleanupLegacyFlash();
                return;
            }
            // test if keypress is capitalized
            if (/^[\w\S\W]$/i.test(event.key)) {
                const isCapital = event.shiftKey;
                if (isCapital) {
                    // capture uppercase
                    keyArray.push((event.key).toUpperCase());
                }
                else {
                    // capture lowercase
                    keyArray.push(event.key);
                }
            }
            // stop when length of array is equal to flashCharacterCount
            if (keyArray.length === this.settings.flashCharacterCount) {
                const inputText = keyArray.join("");
                const escapedInput = escapeRegex(inputText);
                // Legacy mode uses simple regex matching - jump position handled by handleJumpToRegex
                const stringToSearch = escapedInput;
                // Labels always in English - key conversion happens in handleActions
                this.handleJumpToRegex(stringToSearch, this.settings.flashCaseSensitive);
                // Clean up after proceeding
                this.cleanupLegacyFlash();
            }
        };
        // Store handler reference for cleanup
        this.legacyFlashHandler = grabKey;
        contentEl.addEventListener('keydown', grabKey, { capture: true });
    }
    /**
     * Jump to a specific position in the editor.
     * Used by Flash mode when a match is selected.
     */
    jumpToPosition(view$1, index) {
        const cmEditor = this.cmEditor;
        if (cmEditor instanceof view.EditorView) {
            if (this.visualJump?.jump(cmEditor.cm, cmEditor, index)) {
                return;
            }
            cmEditor.dispatch({
                selection: state.EditorSelection.cursor(index),
                scrollIntoView: true
            });
            cmEditor.focus();
            // Reposition cursor after Obsidian's Live Preview processing.
            setTimeout(() => {
                const currentPos = cmEditor.state.selection.main.head;
                if (currentPos !== index) {
                    cmEditor.dispatch({ selection: state.EditorSelection.cursor(index) });
                }
            }, 10);
        }
        else {
            const legacyEditor = cmEditor;
            legacyEditor.setCursor(legacyEditor.posFromIndex(index));
        }
    }
    handleHotkey(heldShiftKey, link) {
        if (link.linkElement) {
            const event = new MouseEvent("click", {
                bubbles: true,
                cancelable: true,
                view: window,
                metaKey: heldShiftKey,
            });
            link.linkElement.dispatchEvent(event);
        }
        else if (link.type === 'internal') {
            const file = this.app.workspace.getActiveFile();
            if (file) {
                // the second argument is for the link resolution
                this.app.workspace.openLinkText(decodeURI(link.linkText), file.path, heldShiftKey, { active: true });
            }
        }
        else if (link.type === 'external') {
            window.open(link.linkText);
        }
        else {
            const index = link.type === 'regex' ? regexJumpPosition(link, this.settings, heldShiftKey) : link.index;
            this.jumpToPosition(this.currentView, index);
        }
    }
    removePopovers(linkHintHtmlElements) {
        const currentView = this.contentElement;
        // Canvas may have disposed of the editor and its view plugins already.
        // Never leave activation locked behind optional rendering cleanup.
        this.isLinkHintActive = false;
        // Remove dimming effect
        currentView?.classList.remove('flash-active');
        // Remove click handler if it exists
        if (this.clickHandler) {
            currentView?.removeEventListener('click', this.clickHandler);
            this.clickHandler = null;
        }
        // Remove keydown handler if it exists (critical for proper cleanup)
        if (this.keyDownHandler) {
            currentView?.removeEventListener('keydown', this.keyDownHandler, { capture: true });
            this.keyDownHandler = null;
        }
        // Cleanup flash controller if active
        // Clear reference FIRST to prevent circular call from deactivate -> onComplete -> removePopovers
        if (this.flashController) {
            const controller = this.flashController;
            this.flashController = null;
            controller.deactivate();
        }
        // Use passed elements or stored elements
        const elements = linkHintHtmlElements !== null && linkHintHtmlElements !== void 0 ? linkHintHtmlElements : this.currentLinkHintHtmlElements;
        elements === null || elements === void 0 ? void 0 : elements.forEach(e => e.remove());
        this.currentLinkHintHtmlElements = undefined;
        currentView?.querySelectorAll('.jl.popover').forEach(e => e.remove());
        if ((this.mode == VIEW_MODE.SOURCE || this.mode == VIEW_MODE.LIVE_PREVIEW) && this.cmEditor?.dom?.isConnected) {
            this.cmEditor.plugin(this.markViewPlugin)?.clean();
            // Also clean flash decorations
            const flashWidget = this.cmEditor.plugin(this.flashViewPlugin);
            if (flashWidget) {
                flashWidget.clear();
            }
            this.refreshEditorView(this.cmEditor);
        }
        this.isLinkHintActive = false;
    }
    removePopoversWithoutPrefixEventKey(eventKey, linkHintHtmlElements = []) {
        const currentView = this.contentElement;
        linkHintHtmlElements === null || linkHintHtmlElements === void 0 ? void 0 : linkHintHtmlElements.forEach(e => {
            if (e.innerHTML.length == 2 && e.innerHTML[0] == eventKey) {
                e.classList.add("matched");
                return;
            }
            e.remove();
        });
        currentView.querySelectorAll('.jl.popover').forEach(e => {
            if (e.innerHTML.length == 2 && e.innerHTML[0] == eventKey) {
                e.classList.add("matched");
                return;
            }
            e.remove();
        });
        if (this.mode == VIEW_MODE.SOURCE || this.mode == VIEW_MODE.LIVE_PREVIEW) {
            this.cmEditor.plugin(this.markViewPlugin)?.filterWithEventKey(eventKey);
            this.refreshEditorView(this.cmEditor);
        }
    }
    handleActions(linkHints, linkHintHtmlElements) {
        const contentElement = this.contentElement;
        if (!linkHints.length) {
            return;
        }
        // Add dimming effect (same as Flash mode)
        contentElement.classList.add('flash-active');
        const chooseHint = createHintSelector(linkHints);
        const handleKeyDown = (event) => {
            // Handle Escape FIRST (before modifier check, since Escape is in modifier list)
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                this.removePopovers(linkHintHtmlElements);
                return;
            }
            if (isModifierKey(event.key)) {
                return;
            }
            const { hint, prefix, shiftKey } = chooseHint(event.key, event.shiftKey);
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (prefix) {
                this.removePopoversWithoutPrefixEventKey(prefix, linkHintHtmlElements);
                return;
            }
            if (hint) this.handleHotkey(shiftKey, hint);
            this.removePopovers(linkHintHtmlElements);
        };
        if (linkHints.length === 1 && this.settings.jumpToLinkIfOneLinkOnly) {
            this.handleHotkey(false, linkHints[0]);
            this.removePopovers(linkHintHtmlElements);
            return;
        }
        // Store references for proper cleanup
        this.currentLinkHintHtmlElements = linkHintHtmlElements;
        this.keyDownHandler = handleKeyDown;
        this.clickHandler = () => this.removePopovers(linkHintHtmlElements);
        contentElement.addEventListener('click', this.clickHandler);
        contentElement.addEventListener('keydown', handleKeyDown, { capture: true });
        this.isLinkHintActive = true;
    }
    /**
     * CodeMirror's vim automatically exits visual mode when executing a command.
     * This keeps track of selection changes so we can restore the selection.
     *
     * This is the same approach taken by the obsidian-vimrc-plugin
     */
    watchForSelectionChange() {
        const updateSelection = this.updateSelection.bind(this);
        const watchForChanges = () => {
            var _a, _b, _c, _d;
            const editor = ((_a = this.app.workspace.activeEditor) === null || _a === void 0 ? void 0 : _a.editor)
                || ((_b = this.app.workspace.getActiveViewOfType(obsidian.MarkdownView)) === null || _b === void 0 ? void 0 : _b.editor);
            const cm = ((_c = editor === null || editor === void 0 ? void 0 : editor.cm) === null || _c === void 0 ? void 0 : _c.cm) || (editor === null || editor === void 0 ? void 0 : editor.cm);
            const handlers = (_d = cm === null || cm === void 0 ? void 0 : cm._handlers) === null || _d === void 0 ? void 0 : _d.cursorActivity;
            if (cm && Array.isArray(handlers) && !handlers.includes(updateSelection)) {
                cm.on("cursorActivity", updateSelection);
                this.register(() => cm.off("cursorActivity", updateSelection));
            }
        };
        this.registerEvent(this.app.workspace.on("active-leaf-change", watchForChanges));
        this.registerEvent(this.app.workspace.on("file-open", watchForChanges));
        watchForChanges();
    }
    updateSelection(editor) {
        var _a, _b;
        const anchor = (_a = editor.listSelections()[0]) === null || _a === void 0 ? void 0 : _a.anchor;
        this.currentCursor = {
            anchor: anchor ? editor.indexFromPos(anchor) : undefined,
            vimMode: (_b = editor.state.vim) === null || _b === void 0 ? void 0 : _b.mode
        };
    }
    /**
     * Apply flash CSS custom properties from settings.
     * Called on load and when settings change.
     */
    applyFlashStyles() {
        document.documentElement.style.setProperty('--flash-label-bg', this.settings.flashLabelBackground);
        document.documentElement.style.setProperty('--flash-label-color', this.settings.flashLabelColor);
        document.documentElement.style.setProperty('--flash-highlight-color', this.settings.flashMatchHighlight);
        document.documentElement.style.setProperty('--flash-dim-opacity', String(this.settings.flashDimOpacity));
    }
}

module.exports = FlashPlugin;
