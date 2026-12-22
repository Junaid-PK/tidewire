// Tiny DOM builders. Text always goes in as text nodes, so feed content can never become markup.
const SVG = 'http://www.w3.org/2000/svg';
function build(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === 'data') for (const [p, x] of Object.entries(v)) el.dataset[p] = x;
    else if (k === 'value' && 'value' in el) el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const c of kids.flat(Infinity))
    if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
}
export const h = (tag, attrs, ...kids) => build(document.createElement(tag), attrs, kids);
export const s = (tag, attrs, ...kids) => build(document.createElementNS(SVG, tag), attrs, kids);
export function fill(el, ...kids) {
  el.replaceChildren();
  add(el, kids);
  return el;
}
/** Outbound link. Anything that is not http(s) renders as plain text. */
export function link(url, text, attrs) {
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(url).protocol);
  } catch {
    /* not a URL */
  }
  return ok
    ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', ...attrs }, text)
    : h('span', attrs, text);
}
export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** What this computer calls the Alt key */
export const ALT = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? 'Option' : 'Alt';
