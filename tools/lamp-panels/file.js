// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Design files: the lamp (shape, lead lines, colours) and the settings that
// belong to it (symmetry, glass, holder), as JSON, with the version of the
// file format. The same shape is kept for designs saved in the browser.
//
// FILE_VERSION goes up only when a change means older code would read a new
// file wrongly. Files from older versions keep opening (the design loader
// upgrades old shapes); a file from a newer version is refused with a
// message rather than half read. No DOM here, so it runs under Node for tests.

export const FILE_FORMAT = 'sloppify-lamp-panels';
// 2: curves are lines with handles, which code for version 1 (curves as
// runs of short lines) would read as straight lines.
export const FILE_VERSION = 2;

// The settings that are part of a design. The rest (tool in use, brush
// sizes, what the view shows) are the editor's, and stay as they are.
const DESIGN_SETTINGS = ['size', 'sym', 'glass', 'jig', 'render'];

export function toFile(design, settings, compactNet, compactTints, name = '', now = new Date()) {
  const s = {};
  for (const k of DESIGN_SETTINGS) if (settings[k] !== undefined) s[k] = structuredClone(settings[k]);
  if (s.jig) delete s.jig.show;
  if (s.render) delete s.render.on;
  return {
    format: FILE_FORMAT,
    version: FILE_VERSION,
    name: String(name || '').slice(0, 120),
    savedAt: now.toISOString(),
    design: { shape: design.shape, net: compactNet(design.net), tints: compactTints(design.tints), ...(design.hold?.length ? { hold: compactTints(design.hold) } : {}) },
    settings: s,
  };
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Reads a file's parsed JSON. { ok: true, name, design, settings } (design
 * and settings still to be checked by the loader), or { ok: false, error }:
 * 'format' (not a design file), 'newer' (from a newer version, with
 * version), 'damaged' (a design file with parts missing).
 */
export function fromFile(o) {
  if (!isPlain(o) || o.format !== FILE_FORMAT) return { ok: false, error: 'format' };
  if (!Number.isInteger(o.version) || o.version < 1) return { ok: false, error: 'damaged' };
  if (o.version > FILE_VERSION) return { ok: false, error: 'newer', version: o.version };
  if (!isPlain(o.design) || !isPlain(o.design.shape) || !isPlain(o.design.net)) return { ok: false, error: 'damaged' };
  const settings = {};
  if (isPlain(o.settings)) for (const k of DESIGN_SETTINGS) if (o.settings[k] !== undefined) settings[k] = o.settings[k];
  return { ok: true, name: typeof o.name === 'string' ? o.name.slice(0, 120) : '', design: o.design, settings };
}

// A file name from a design's name: letters, digits and dashes.
export function fileName(name) {
  const base = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${base || 'lamp'}.lamp.json`;
}
