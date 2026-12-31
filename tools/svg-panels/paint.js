// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Works out how an element is painted, without a browser's style engine:
// presentation attributes, then <style> rules with simple selectors (tag,
// .class, #id and combinations of them), then the style attribute, with
// inheritance from the parent. Pure: elements only need localName and
// getAttribute, so it runs in tests.

const INHERITED = ['fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity', 'visibility'];
const OWN = { display: 'inline', opacity: '1', 'vector-effect': 'none' };
const PROPS = new Set([...INHERITED, ...Object.keys(OWN)]);

export const ROOT_STYLE = {
  fill: 'black', 'fill-rule': 'nonzero', 'fill-opacity': '1',
  stroke: 'none', 'stroke-width': '1', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter', 'stroke-miterlimit': '4', 'stroke-opacity': '1',
  visibility: 'visible', ...OWN, faded: false,
};

export function parseDeclarations(text) {
  const out = {};
  for (const part of String(text || '').split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).replace(/!important/i, '').trim();
    if (PROPS.has(prop) && value) out[prop] = value;
  }
  return out;
}

const COMPOUND = /^([a-zA-Z][\w-]*|\*)?((?:[.#][\w-]+)*)$/;

/** Rules from a style sheet's text. Selectors other than simple compounds are skipped. */
export function parseCss(text) {
  const rules = [];
  const src = String(text || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const walk = (s) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) break;
      const prelude = s.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < s.length && depth) { if (s[j] === '{') depth++; else if (s[j] === '}') depth--; j++; }
      const body = s.slice(open + 1, j - 1);
      i = j;
      if (prelude.startsWith('@')) { if (/^@media/i.test(prelude)) walk(body); continue; }
      const decls = parseDeclarations(body);
      if (!Object.keys(decls).length) continue;
      for (const sel of prelude.split(',')) {
        const m = sel.trim().match(COMPOUND);
        if (!m || !sel.trim()) continue;
        const parts = m[2].match(/[.#][\w-]+/g) || [];
        const ids = parts.filter((p) => p[0] === '#').map((p) => p.slice(1));
        const classes = parts.filter((p) => p[0] === '.').map((p) => p.slice(1));
        const tag = m[1] && m[1] !== '*' ? m[1] : null;
        rules.push({ tag, ids, classes, spec: ids.length * 10000 + classes.length * 100 + (tag ? 1 : 0), order: rules.length, decls });
      }
    }
  };
  walk(src);
  return rules.sort((a, b) => a.spec - b.spec || a.order - b.order);
}

function matches(rule, el) {
  if (rule.tag && rule.tag !== el.localName) return false;
  if (rule.ids.length && !rule.ids.every((id) => id === el.getAttribute('id'))) return false;
  if (rule.classes.length) {
    const own = new Set(String(el.getAttribute('class') || '').split(/\s+/));
    if (!rule.classes.every((c) => own.has(c))) return false;
  }
  return true;
}

/** The computed style of an element, given its parent's. */
export function computeStyle(el, parent = ROOT_STYLE, rules = []) {
  const out = { ...OWN };
  for (const p of INHERITED) out[p] = parent[p];
  for (const p of PROPS) { const v = el.getAttribute(p); if (v != null && v.trim()) out[p] = v.trim(); }
  for (const r of rules) if (matches(r, el)) Object.assign(out, r.decls);
  Object.assign(out, parseDeclarations(el.getAttribute('style')));
  for (const p of PROPS) if (out[p] === 'inherit') out[p] = p in OWN ? OWN[p] : parent[p];
  out.faded = parent.faded || parseFloat(out.opacity) === 0;
  return out;
}

const WHITE = new Set(['white', '#fff', '#ffff', '#ffffff', '#ffffffff', 'rgb(255,255,255)', 'rgba(255,255,255,1)']);
const norm = (v) => String(v || '').toLowerCase().replace(/\s/g, '');
const painted = (paint, opacity) => !['', 'none', 'transparent'].includes(norm(paint)) && parseFloat(opacity) !== 0;

/**
 * What an element puts on the page as ink: its stroke (width, cap, join,
 * miter limit) and its fill (rule). White fills are left out, so a white
 * background doesn't cover the drawing.
 */
export function inkOf(style) {
  if (style.display === 'none' || style.faded || style.visibility === 'hidden' || style.visibility === 'collapse') return { stroke: null, fill: null };
  const width = parseFloat(style['stroke-width']);
  const stroke = painted(style.stroke, style['stroke-opacity']) && width > 0 ? {
    width,
    cap: ['round', 'square'].includes(style['stroke-linecap']) ? style['stroke-linecap'] : 'butt',
    join: ['round', 'bevel'].includes(style['stroke-linejoin']) ? style['stroke-linejoin'] : 'miter',
    miter: Math.max(1, parseFloat(style['stroke-miterlimit']) || 4),
    fixed: style['vector-effect'] === 'non-scaling-stroke',
  } : null;
  const fill = painted(style.fill, style['fill-opacity']) && !WHITE.has(norm(style.fill))
    ? { rule: style['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero' } : null;
  return { stroke, fill };
}
