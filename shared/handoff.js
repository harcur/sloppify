// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Handing a file from one tool to another in the link, after the "#", so
// the tools share no saved state and nothing is sent to the server: the
// part after "#" never leaves the browser. The text is compressed
// (deflate) where the browser can, and written as base64url.
//   #<key>=d.<deflated>  or  #<key>=p.<plain UTF-8>
// No DOM access in this file, so it runs under Node for tests.

const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
};
// Through a (de)compression stream, stopping past max bytes.
async function pipe(bytes, stream, max = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { reader.cancel(); throw new Error('too large'); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** The hash ("#key=...") that carries text. */
export async function encodeHandoff(key, text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'function') {
    try { return `#${key}=d.${b64url(await pipe(bytes, new CompressionStream('deflate-raw')))}`; } catch { /* plain below */ }
  }
  return `#${key}=p.${b64url(bytes)}`;
}

/** The text a hash carries under key, or null (none, or unreadable). Never larger than max bytes. */
export async function decodeHandoff(hash, key, max = 20 * 1024 * 1024) {
  const m = new RegExp(`^#${key}=([dp])\\.([A-Za-z0-9_-]+)$`).exec(hash || '');
  if (!m) return null;
  try {
    let bytes = unb64url(m[2]);
    if (m[1] === 'd') {
      if (typeof DecompressionStream !== 'function') return null;
      bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), max);
    }
    if (bytes.length > max) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
