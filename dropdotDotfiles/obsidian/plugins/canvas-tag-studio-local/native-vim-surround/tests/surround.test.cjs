const test = require('node:test');
const assert = require('node:assert/strict');
const { delimiter, findPair, wrap, replacePair } = require('../src/surround');

function result(text, operation) {
    for (const { from, to = from, insert } of operation.changes.toReversed()) {
        text = text.slice(0, from) + insert + text.slice(to);
    }
    return [text, operation.cursor];
}

function edit(text, cursor, key, replacement, depth) {
    const pair = delimiter(key);
    const target = findPair(text, cursor, pair, depth);
    return target ? result(text, replacePair(text, target, pair, delimiter(replacement))) : null;
}

test('all four bracket pairs distinguish padded opening and tight closing keys', () => {
    for (const [open, close] of ['()', '[]', '{}', '<>']) {
        assert.deepEqual(delimiter(open), { open, close, padded: true });
        assert.deepEqual(delimiter(close), { open, close, padded: false });
        assert.deepEqual(result('word', wrap('word', 0, 4, delimiter(open))), [open + ' word ' + close, 2]);
        assert.deepEqual(result('word', wrap('word', 0, 4, delimiter(close))), [open + 'word' + close, 1]);
    }
    for (const key of ['"', "'", '*', 'é', '🔸']) {
        assert.deepEqual(delimiter(key), { open: key, close: key, padded: false });
    }
    for (const key of [' ', '\t', '\x00', '\u200b', 'Escape', '', 'ab', '\ud800']) {
        assert.equal(delimiter(key), null);
    }
});

test('brackets resolve from the inside out, across lines and at their own boundaries', () => {
    const text = '(outside\n  (one) (inside)\nend)';
    const cursor = text.indexOf('inside');
    const last = text.length - 1;
    assert.deepEqual(findPair(text, cursor, delimiter(')')), { left: cursor - 1, right: cursor + 6 });
    assert.deepEqual(findPair(text, cursor, delimiter(')'), 2), { left: 0, right: last });
    assert.deepEqual(findPair(text, 0, delimiter(')')), { left: 0, right: last });
    assert.deepEqual(findPair(text, last, delimiter(')')), { left: 0, right: last });
    assert.equal(findPair(text, cursor, delimiter(')'), 3), null);
    assert.equal(findPair('[(word]', 3, delimiter(')')), null);
});

test('forward bracket search counts complete pairs in opening order across lines', () => {
    const pair = delimiter(')');
    const text = '(past) go\n([other] (inner)) (next)';
    const cursor = text.indexOf('go');
    assert.deepEqual(findPair(text, cursor, pair), {
        left: text.indexOf('([other]'), right: text.indexOf('))') + 1
    });
    assert.deepEqual(findPair(text, cursor, pair, 2), {
        left: text.indexOf('(inner)'), right: text.indexOf('))')
    });
    assert.deepEqual(findPair(text, cursor, pair, 3), { left: text.indexOf('(next)'), right: text.length - 1 });
    assert.equal(findPair(text, cursor, pair, 4), null);
    assert.equal(findPair(text, text.indexOf('inner'), pair, 3), null);
    assert.equal(findPair('(past) go', 7, pair), null);
    assert.deepEqual(findPair('go ( open (closed)', 0, pair), { left: 10, right: 17 });
});

test('symmetric pairs use only the cursor line and ignore odd runs of backslashes', () => {
    const text = String.raw`before "a\"b\\\"c\\" after "next"`;
    assert.deepEqual(findPair(text, text.indexOf('b', 8), delimiter('"')),
        { left: text.indexOf('"'), right: text.indexOf('" after') });
    const next = text.lastIndexOf('"next"');
    assert.deepEqual(findPair(text, text.indexOf('after'), delimiter('"')), { left: next, right: next + 5 });
    assert.equal(edit(text, text.indexOf('b', 8), '"', undefined, 2), null);
    assert.equal(edit('"first\nsecond"', 10, '"'), null);
    assert.deepEqual(edit('"first\n"second"', 9, '"'), ['"first\nsecond', 7]);
    assert.deepEqual(edit('🔸é🔸', 2, '🔸'), ['é', 0]);
});

test('forward symmetric search skips escaped delimiters and respects the cursor line', () => {
    const text = 'go \\"escaped "first" "second"\n"third"';
    const pair = delimiter('"');
    const first = text.indexOf('"first"');
    const second = text.indexOf('"second"');
    assert.deepEqual(findPair(text, 0, pair), { left: first, right: first + 6 });
    assert.deepEqual(findPair(text, 0, pair, 2), { left: second, right: second + 7 });
    assert.equal(findPair(text, 0, pair, 3), null);
    assert.equal(findPair(text, first + 1, pair, 2), null);
    assert.deepEqual(findPair('go 🔸word🔸', 0, delimiter('🔸')), { left: 3, right: 9 });
});

test('closing targets preserve padding and opening targets trim only inner spaces and tabs', () => {
    assert.deepEqual(edit('a ( \tword\t ) b', 7, ')'), ['a  \tword\t  b', 2]);
    assert.deepEqual(edit('a ( \tword\t ) b', 7, '('), ['a word b', 2]);
    assert.deepEqual(edit('( \tword\t )', 5, '(', '['), ['[ word ]', 2]);
    assert.deepEqual(edit('(\t\n  one\n   )', 6, '('), ['\n  one\n   ', 0]);
    assert.deepEqual(edit('(\n  one  \n)', 6, '('), ['\n  one  \n', 0]);
    assert.deepEqual(edit('(\u00a0x\u00a0)', 2, '('), ['\u00a0x\u00a0', 0]);
});

test('empty content and identical changes resolve without producing invalid ranges', () => {
    assert.deepEqual(result('', wrap('', 0, 0, delimiter('('))), ['(  )', 2]);
    assert.deepEqual(edit('()', 0, ')', ']'), ['[]', 1]);
    assert.deepEqual(edit('( \t )', 3, '('), ['', 0]);
    assert.deepEqual(edit('""', 1, '"'), ['', 0]);
    assert.deepEqual(replacePair('(a)', { left: 0, right: 2 }, delimiter(')'), delimiter(')')),
        { changes: [], cursor: 1 });
});

test('multiline surrounds preserve content and never split surrogate pairs', () => {
    const text = 'first\n  one\n\ttwo\nlast';
    const from = text.indexOf('  one');
    const to = text.indexOf('\nlast');
    assert.deepEqual(result(text, wrap(text, from, to, delimiter('{'), true)),
        ['first\n  {\n  one\n\ttwo\n  }\nlast', from + 4]);
    assert.deepEqual(result(text, wrap(text, from, to, delimiter('"'))),
        ['first\n"  one\n\ttwo"\nlast', from + 1]);
    assert.deepEqual(result('a😄z', wrap('a😄z', 1, 2, delimiter(')'))), ['a(😄)z', 2]);
    assert.deepEqual(result('a😄z', wrap('a😄z', 2, 3, delimiter('🔸'))), ['a🔸😄🔸z', 3]);
});
