// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Design files: what's saved, the version, and what's refused.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, buildShape, cleanProfile } from '../../tools/lamp-panels/shape.js';
import * as N from '../../tools/lamp-panels/net.js';
import { layoutNet } from '../../tools/lamp-panels/convert.js';
import { cleanTints, compactTints, setTint, carryTints, tintFaces, cleanHold, HOLD } from '../../tools/lamp-panels/tint.js';
import { toFile, fromFile, fileName, cleanCover, cleanPhoto, FILE_FORMAT, FILE_VERSION } from '../../tools/lamp-panels/file.js';

const SYM = { n: 8, mirror: true };
function design() {
  const shape = cleanProfile(PRESETS.bell), sh = buildShape(shape);
  return { shape, net: layoutNet(sh, shape, 'rows', { sym: SYM, size: 45 }), tints: [] };
}
const settings = {
  tool: 'draw', size: 45, labels: true, sym: SYM,
  glass: { thickness: 4, gap: 1.2, ref: 'outer', round: 3, fit: 1 },
  jig: { width: 6, wall: 2, depth: 6, clear: 9, gap: 3, tol: 0.2, ridge: true, span: 2, show: true },
  render: { on: true, foil: 1.6 },
};

test('the pieces painted for the holder are kept in the file, and follow edits', () => {
  const d = design(), sh = buildShape(d.shape);
  const hold = setTint(d.net, sh, [], 3, HOLD);
  const r = fromFile(JSON.parse(JSON.stringify(toFile({ ...d, hold }, settings, N.compactNet, compactTints))));
  const back = cleanHold(r.design.hold);
  assert.deepEqual([...tintFaces(d.net, sh, back).keys()], [3]);
  // Filled into smaller pieces, all of them are held.
  const cut = N.fillFace(d.net, sh, 3, 45, {}, 4);
  assert.ok(tintFaces(cut, sh, carryTints(d.net, cut, sh, back)).size > 1);
  assert.deepEqual(cleanHold([['x', 1], null, [1, 5]]), [{ th: 1, t: 1, c: HOLD }]);
  assert.deepEqual(cleanHold(undefined), []);
});

test('a design file carries the format, its version, the lamp and the design settings', () => {
  const d = design();
  const f = toFile(d, settings, N.compactNet, compactTints, 'Bell lamp', new Date('2026-01-02T03:04:05Z'));
  assert.equal(f.format, FILE_FORMAT);
  assert.equal(f.version, FILE_VERSION);
  assert.equal(f.name, 'Bell lamp');
  assert.equal(f.savedAt, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(Object.keys(f.settings).sort(), ['glass', 'jig', 'render', 'size', 'sym']);
  // What the editor shows (tool, labels, the holder or render on screen) isn't part of it.
  assert.equal(f.settings.jig.show, undefined);
  assert.equal(f.settings.render.on, undefined);
  assert.equal(settings.jig.show, true, 'the settings themselves are left alone');

  // Through JSON and back: the same lines.
  const r = fromFile(JSON.parse(JSON.stringify(f)));
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Bell lamp');
  assert.deepEqual(r.settings.glass, settings.glass);
  const net = N.cleanNet(r.design.net);
  assert.equal(net.nodes.length, d.net.nodes.length);
  assert.equal(net.edges.length, d.net.edges.length);
  for (let i = 0; i < net.nodes.length; i++) {
    assert.ok(Math.abs(net.nodes[i].th - d.net.nodes[i].th) < 1e-4 && Math.abs(net.nodes[i].t - d.net.nodes[i].t) < 1e-4, `node ${i}`);
  }
  assert.deepEqual(cleanTints(r.design.tints), []);
});

test('files from a newer version, other files and damaged ones are refused', () => {
  const f = toFile(design(), settings, N.compactNet, compactTints, 'x');
  assert.deepEqual(fromFile({ ...f, version: FILE_VERSION + 1 }), { ok: false, error: 'newer', version: FILE_VERSION + 1 });
  assert.equal(fromFile({ ...f, format: 'sloppify-backup' }).error, 'format');
  assert.equal(fromFile(null).error, 'format');
  assert.equal(fromFile([]).error, 'format');
  assert.equal(fromFile({ ...f, version: '1' }).error, 'damaged');
  assert.equal(fromFile({ ...f, design: { shape: f.design.shape } }).error, 'damaged');
  // Older files keep opening (version 1 is the first).
  assert.equal(fromFile({ ...f, version: 1 }).ok, true);
  // Unknown settings in a file are dropped.
  assert.deepEqual(Object.keys(fromFile({ ...f, settings: { tool: 'erase', glass: f.settings.glass } }).settings), ['glass']);
});

test('file names come from the design name', () => {
  assert.equal(fileName('Bell lamp, v2!'), 'bell-lamp-v2.lamp.json');
  assert.equal(fileName('Ålesund kuppel'), 'alesund-kuppel.lamp.json');
  assert.equal(fileName(''), 'lamp.lamp.json');
  assert.equal(fileName('***'), 'lamp.lamp.json');
});

test('the cover page and its photo travel with the design, and only a JPEG gets in', () => {
  const photo = { src: 'data:image/jpeg;base64,/9j/4AAQ', w: 1400, h: 900 };
  const cover = { on: true, picture: 'photo', title: 'Bell', author: 'A', time: '14 hours', description: 'Two\nlines' };
  const f = toFile(design(), { ...settings, cover }, N.compactNet, compactTints, 'x', new Date(), photo);
  const r = fromFile(JSON.parse(JSON.stringify(f)));
  assert.deepEqual(r.settings.cover, cover);
  assert.deepEqual(cleanCover(r.settings.cover), cover);
  assert.deepEqual(r.photo, photo);
  assert.equal(fromFile(JSON.parse(JSON.stringify(toFile(design(), settings, N.compactNet, compactTints)))).photo, null);
  for (const src of ['https://example.com/a.jpg', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,x"y', 7]) assert.equal(cleanPhoto({ ...photo, src }), null);
  assert.equal(cleanPhoto({ ...photo, w: 0 }), null);
  const c = cleanCover({ on: 1, picture: 'x', title: 5, author: 'a'.repeat(500) });
  assert.equal(c.on, false); assert.equal(c.picture, 'lamp'); assert.equal(c.title, ''); assert.equal(c.author.length, 120);
});
