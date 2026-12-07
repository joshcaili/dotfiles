const brackets = new Map([
    ['(', ')'], ['[', ']'], ['{', '}'], ['<', '>']
]);
const closing = new Map([...brackets].map(([open, close]) => [close, open]));

function delimiter(key) {
    if (typeof key !== 'string' || !/^[^\s\p{C}]$/u.test(key)) return null;
    if (brackets.has(key)) return { open: key, close: brackets.get(key), padded: true };
    if (closing.has(key)) return { open: closing.get(key), close: key, padded: false };
    return { open: key, close: key, padded: false };
}

// CodeMirror uses UTF-16 offsets. Never insert between a surrogate pair.
function characterBoundary(text, offset, direction) {
    const before = text.charCodeAt(offset - 1);
    const after = text.charCodeAt(offset);
    return before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF
        ? offset + direction : offset;
}

function lineStart(text, offset) {
    return offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1;
}

function lineEnd(text, offset) {
    const end = text.indexOf('\n', offset);
    return end === -1 ? text.length : end;
}

function findPair(text, cursor, pair, count = 1) {
    if (!pair || !Number.isSafeInteger(count) || count < 1) return null;
    const { open, close } = pair;
    if (open === close) return findSymmetricPair(text, cursor, open, count);

    // A missing enclosing depth is a no-op if any pair encloses the cursor.
    const enclosing = findEnclosingBrackets(text, cursor, open, close, count);
    return enclosing.length ? enclosing[count - 1] ?? null : findForwardBrackets(text, cursor, open, close, count);
}

function findSymmetricPair(text, cursor, key, count) {
    const start = lineStart(text, cursor);
    const end = lineEnd(text, cursor);
    let left = null;
    let escaped = false;
    for (let index = start; index < end;) {
        if (!escaped && text.startsWith(key, index)) {
            if (left === null) {
                left = index;
            } else {
                const match = { left, right: index };
                if (left > cursor) {
                    if (--count === 0) return match;
                } else if (cursor < index + key.length) {
                    return count === 1 ? match : null;
                }
                left = null;
            }
            index += key.length;
            escaped = key === '\\';
        } else {
            escaped = !escaped && text[index] === '\\';
            index++;
        }
    }
    return null;
}

function findEnclosingBrackets(text, cursor, open, close, count) {
    // Scan outward from the cursor, skipping pairs wholly to either side.
    const lefts = [];
    let nested = 0;
    for (let index = cursor; index >= 0; index--) {
        if (text[index] === open) {
            if (nested) nested--;
            else {
                lefts.push(index);
                if (lefts.length === count) break;
            }
        } else if (index < cursor && text[index] === close) nested++;
    }

    const enclosing = [];
    nested = 0;
    for (let index = cursor; index < text.length && enclosing.length < lefts.length; index++) {
        if (index > cursor && text[index] === open) nested++;
        else if (text[index] === close) {
            if (nested) nested--;
            else enclosing.push({ left: lefts[enclosing.length], right: index });
        }
    }
    return enclosing;
}

function findForwardBrackets(text, cursor, open, close, count) {
    const candidates = [];
    const stack = [];
    for (let index = cursor + 1; index < text.length; index++) {
        if (text[index] === open) {
            const candidate = { left: index, right: null };
            candidates.push(candidate);
            stack.push(candidate);
        } else if (text[index] === close && stack.length) {
            stack.pop().right = index;
            if (!stack.length && candidates.length >= count) return candidates[count - 1];
        }
    }
    // Unmatched opening brackets can precede complete pairs.
    for (const candidate of candidates) {
        if (candidate.right !== null && --count === 0) return candidate;
    }
    return null;
}

function wrap(text, from, to, pair, linewise = false) {
    if (linewise) {
        const indent = /^[ \t]*/.exec(text.slice(from, lineEnd(text, from)))[0];
        return around(from, to, indent + pair.open + '\n', '\n' + indent + pair.close);
    }
    const pad = pair.padded ? ' ' : '';
    const start = characterBoundary(text, from, -1);
    const end = characterBoundary(text, to, 1);
    return around(start, end, pair.open + pad, pad + pair.close);
}

function around(from, to, prefix, suffix) {
    return {
        changes: from === to
            ? [{ from, insert: prefix + suffix }]
            : [{ from, insert: prefix }, { from: to, insert: suffix }],
        cursor: from + prefix.length
    };
}

function replacePair(text, target, pair, replacement) {
    const { left, right } = target;
    let start = left + pair.open.length;
    let end = right;
    if (pair.padded) {
        while (start < end && isPadding(text[start])) start++;
        let trimEnd = end;
        while (trimEnd > start && isPadding(text[trimEnd - 1])) trimEnd--;
        // Keep indentation on a separate closing line.
        if (trimEnd === 0 || text[trimEnd - 1] !== '\n') end = trimEnd;
    }

    const pad = replacement?.padded ? ' ' : '';
    const prefix = replacement ? replacement.open + pad : '';
    const suffix = replacement ? pad + replacement.close : '';
    const after = right + pair.close.length;
    return {
        changes: [
            { from: left, to: start, insert: prefix },
            { from: end, to: after, insert: suffix }
        ].filter(({ from, to, insert }) => text.slice(from, to) !== insert),
        cursor: left + prefix.length
    };
}

function isPadding(character) {
    return character === ' ' || character === '\t';
}

module.exports = { delimiter, findPair, lineStart, lineEnd, wrap, replacePair };
