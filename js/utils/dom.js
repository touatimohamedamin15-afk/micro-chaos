/**
 * Tiny DOM helpers used across the hub.
 * Keeping them framework-free is intentional: the whole app must stay portable
 * to an Android WebView without a build step.
 */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/** Create an element with optional class name and text. */
export function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

/** Remove every child from a node (cheaper and safer than innerHTML = ''). */
export function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** Escape text when a trusted template needs to embed untrusted strings. */
export function escapeHTML(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** "Nadia" -> "N" / "Captain Chaos" -> "CC". */
export function initials(name) {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || '?';
}

/** Clamp a number to a safe integer range. */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value) || 0));
}

/** Wait for a DOM paint (used before focus / entrance animations). */
export function nextPaint() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
