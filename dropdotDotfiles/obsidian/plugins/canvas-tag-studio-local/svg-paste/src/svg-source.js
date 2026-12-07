const svgNamespace = 'http://www.w3.org/2000/svg';

// A bare SVG root needs the default namespace when saved as a standalone image.
const unqualifiedRoot = /^(?:\s+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE\s[^>]*>)*<svg(?=[\s/>])/;

function clipboardSvg(text, parser) {
    let source = text.trim();
    if (!source.startsWith('<') || !/<(?:[\w.-]+:)?svg(?=[\s/>])/.test(source)) return null;

    const document = parser.parseFromString(source, 'image/svg+xml');
    const root = document.documentElement;
    if (root?.localName !== 'svg' || document.getElementsByTagNameNS('*', 'parsererror').length) return null;
    if (root.namespaceURI !== svgNamespace) {
        if (root.namespaceURI !== null || root.hasAttribute('xmlns')) return null;
        const opening = source.match(unqualifiedRoot)?.[0];
        if (!opening) return null;
        source = `${opening} xmlns="${svgNamespace}"${source.slice(opening.length)}`;
    }

    return source.replace(/^<\?xml\s[^?]*\?>/, declaration =>
        declaration.replace(/\bencoding\s*=\s*(['"])([^'"]*)\1/, (original, _quote, encoding) =>
            /^utf-8$/i.test(encoding) ? original : 'encoding="UTF-8"'));
}

module.exports = { clipboardSvg };
