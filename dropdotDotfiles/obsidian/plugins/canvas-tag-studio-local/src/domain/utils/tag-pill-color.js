"use strict";

const DEFAULT_TAG_PILL_COLOR = "var(--background-secondary-alt)";

/**
 * Return the sole usable shared color value for a tag pill. The legacy
 * top-level tag.color field is intentionally ignored.
 */
function resolveTagPillColor(tag) {
  const rawColor = tag && tag.properties ? tag.properties.color : undefined;
  const values = Array.isArray(rawColor) ? rawColor : rawColor == null ? [] : [rawColor];
  if (values.length !== 1 || typeof values[0] !== "string") return null;
  const color = values[0].trim();
  return color || null;
}

function applyTagPillColor(pill, tag) {
  const color = resolveTagPillColor(tag);
  pill.style.backgroundColor = DEFAULT_TAG_PILL_COLOR;
  if (color) {
    // Let the browser accept the full CSS color grammar (including HTML
    // color names) rather than maintaining a restrictive color whitelist.
    pill.style.backgroundColor = color;
    if (!pill.style.backgroundColor) return null;
    pill.style.color = "#ffffff";
    pill.style.textShadow = "0px 1px 2px rgba(0,0,0,0.6)";
    pill.style.border = "none";
  }
  return color;
}

module.exports = { DEFAULT_TAG_PILL_COLOR, resolveTagPillColor, applyTagPillColor };
