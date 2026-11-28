/* ModifyTXD - extract textures from a GTA SA .txd as images, and add images (car paint colours) into it. */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
const SA = { version: 0x36003, build: 0xFFFF };
const S = { txd: null, name: '', dirty: false, sel: new Set(), undo: [], addOpt: { fmt: 'auto', mips: true, same: 'replace', prefix: '' } };
const cache = new WeakMap();

const ICON = {
  open: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', save: 'M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 3v5h8V3M7 21v-7h10v7',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3', plus: 'M12 5v14M5 12h14', down: 'M12 4v11m0 0 4-4m-4 4-4-4M5 20h14', trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  pen: 'M4 20h4L19 9l-4-4L4 16z', sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5', moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  close: 'M6 6l12 12M18 6 6 18', check: 'M5 12l5 5 9-10', file: 'M6 3h8l4 4v14H6zM14 3v4h4',
};
function ic(n) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON[n]); s.append(p); return s; }
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in (attrs || {})) { const v = attrs[k]; if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'text') e.textContent = v;
    else if (k === 'value') e.value = v; else if (k === 'checked' || k === 'disabled') e[k] = true; else e.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const btn = (label, icon, cls, fn, extra) => h('button', Object.assign({ class: 'btn ' + (cls || ''), onclick: fn }, extra || {}), icon ? ic(icon) : null, label ? h('span', { text: label }) : null);
let toastT; function toast(m) { let e = $('#toast'); if (!e) { e = h('div', { id: 'toast', role: 'status' }); document.body.append(e); } e.textContent = m; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, 3200); }
const baseName = n => n.replace(/\.[^.]+$/, '');
const safe = n => (n || 'texture').replace(/[\\/:*?"<>|]/g, '_');
const fmtLabel = x => x.unsupported ? '\u0e44\u0e21\u0e48\u0e23\u0e2d\u0e07\u0e23\u0e31\u0e1a' : ({ RGB888_24: 'RGB888', XRGB1555: 'RGB555' }[x.fmt] || x.fmt);

/* ---------- save / download ---------- */
let dlCap, dlTried = false;
async function saveFile(filename, data) {
  if (!dlTried) { dlTried = true; try { dlCap = window.claude && window.claude.use ? await window.claude.use('downloads') : null; } catch (e) { dlCap = null; } }
  if (dlCap) { try { await dlCap.save({ filename, data }); return true; } catch (e) { if (!e || e.code !== 'declined') toast('\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e44\u0e21\u0e48\u0e2a\u0e33\u0e40\u0e23\u0e47\u0e08: ' + ((e && (e.message || e.code)) || e)); return false; } }
  const a = h('a', { href: URL.createObjectURL(new Blob([data])), download: filename }); document.body.append(a); a.click(); a.remove(); return true;
}
async function pngBytes(rgba, w, hh) {
  const c = document.createElement('canvas'); c.width = w; c.height = hh; c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, hh), 0, 0);
  const b = await new Promise(r => c.toBlob(r, 'image/png')); return new Uint8Array(await b.arrayBuffer());
}

/* ---------- reading files (txd or zip containing a txd) ---------- */
async function unzipFirst(buf, re) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf); let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('zip \u0e44\u0e21\u0e48\u0e16\u0e39\u0e01\u0e15\u0e49\u0e2d\u0e07'); let p = dv.getUint32(e + 16, true); const n = dv.getUint16(e + 10, true);
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)); p += 46 + nl + el + cl;
    if (!re.test(name)) continue;
    const ds = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true); const raw = u8.subarray(ds, ds + csz);
    if (method === 0) return { name, data: raw.slice().buffer };
    const out = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer(); return { name, data: out };
  }
  throw new Error('\u0e44\u0e21\u0e48\u0e1e\u0e1a\u0e44\u0e1f\u0e25\u0e4c .txd \u0e43\u0e19 zip');
}
async function loadFile(f) {
  if (S.dirty && S.txd && !await ask('\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e44\u0e14\u0e49\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01', '\u0e01\u0e32\u0e23\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e41\u0e1b\u0e25\u0e07\u0e17\u0e35\u0e48\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e08\u0e30\u0e2b\u0e32\u0e22\u0e16\u0e49\u0e32\u0e40\u0e1b\u0e34\u0e14\u0e44\u0e1f\u0e25\u0e4c\u0e43\u0e2b\u0e21\u0e48', '\u0e40\u0e1b\u0e34\u0e14\u0e44\u0e1f\u0e25\u0e4c\u0e43\u0e2b\u0e21\u0e48')) return;
  try {
    let buf = await f.arrayBuffer(), name = f.name.replace(/\.txt$/i, '');
    if (new Uint8Array(buf, 0, 2)[0] === 0x50 && new Uint8Array(buf, 0, 2)[1] === 0x4B) { const z = await unzipFirst(buf, /\.txd$/i); buf = z.data; name = z.name.split('/').pop(); }
    const warn = []; const txd = RW.parse(buf, (l, m) => warn.push(m));
    txd.platform = (txd.textures.find(x => x.platform === 'D3D8' || x.platform === 'D3D9') || { platform: txd.deviceId === 8 ? 'D3D8' : 'D3D9' }).platform;
    S.txd = txd; S.name = name; S.dirty = false; S.sel = new Set(); S.undo = []; render();
    const un = txd.textures.filter(x => x.unsupported).length;
    toast(`\u0e40\u0e1b\u0e34\u0e14\u0e41\u0e25\u0e49\u0e27 ${txd.textures.length} \u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c` + (un ? ` (${un} \u0e15\u0e31\u0e27\u0e14\u0e39\u0e44\u0e21\u0e48\u0e44\u0e14\u0e49 \u0e41\u0e15\u0e48\u0e04\u0e07\u0e44\u0e27\u0e49\u0e15\u0e2d\u0e19\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01)` : '') + (warn.length ? ' \u00b7 \u0e21\u0e35\u0e04\u0e33\u0e40\u0e15\u0e37\u0e2d\u0e19' : ''));
  } catch (err) { toast('\u0e40\u0e1b\u0e34\u0e14\u0e44\u0e1f\u0e25\u0e4c\u0e44\u0e21\u0e48\u0e44\u0e14\u0e49: ' + err.message); }
}
function newTxd() { return { lib: RW.encodeLib(SA.version, SA.build), version: SA.version, build: SA.build, deviceId: 9, platform: 'D3D9', textures: [], ext: new Uint8Array(0) }; }

/* ---------- model ---------- */
function snap() { return { lib: S.txd.lib, textures: S.txd.textures.map(x => ({ ...x, mips: x.mips.slice() })) }; }
function commit(fn) { S.undo.push(snap()); if (S.undo.length > 30) S.undo.shift(); fn(); S.dirty = true; render(); }
function undo() { if (!S.undo.length) return; const s = S.undo.pop(); S.txd.textures = s.textures; S.txd.lib = s.lib; S.sel = new Set([...S.sel].filter(i => i < S.txd.textures.length)); S.dirty = true; render(); }
const selTex = () => [...S.sel].sort((a, b) => a - b).map(i => S.txd.textures[i]).filter(Boolean);
function info(x) {
  let c = cache.get(x); if (c) return c; c = { thumb: null, avg: null }; cache.set(x, c);
  if (x.unsupported) return c;
  let lv = 0; for (let i = 0; i < x.mips.length; i++) if (Math.max(x.mips[i].w, x.mips[i].h) >= 128) lv = i;
  try {
    const d = RW.decodeLevel(x, lv); c.thumb = d;
    let r = 0, g = 0, b = 0, n = 0; for (let i = 0; i < d.rgba.length; i += 4) if (d.rgba[i + 3] > 20) { r += d.rgba[i]; g += d.rgba[i + 1]; b += d.rgba[i + 2]; n++; }
    if (n) c.avg = [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  } catch (e) { c.err = e.message; }
  return c;
}
const hex = a => '#' + a.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
function uniqueName(n, used) { let nm = n, i = 1; while (used.has(nm.toLowerCase())) nm = n.slice(0, 28) + '_' + i++; return nm; }

/* ---------- render ---------- */
function render() {
  document.title = 'ModifyTXD';
  const tools = $('#tools'); tools.replaceChildren(
    h('button', { class: 'ib', 'aria-label': '\u0e22\u0e49\u0e2d\u0e19\u0e01\u0e25\u0e31\u0e1a', disabled: !S.undo.length, onclick: undo }, ic('undo')),
    h('button', { class: 'ib', 'aria-label': '\u0e2a\u0e25\u0e31\u0e1a\u0e18\u0e35\u0e21', onclick: toggleTheme }, ic(curTheme() === 'dark' ? 'sun' : 'moon')));
  const m = $('#main'), bar = $('#actbar'); m.replaceChildren(); bar.replaceChildren(); bar.hidden = !S.txd;
  if (!S.txd) { m.append(h('div', { id: 'empty' }, h('div', { class: 'mark' }, h('i'), h('i'), h('i'), h('i')), h('h2', { text: '\u0e40\u0e1b\u0e34\u0e14\u0e44\u0e1f\u0e25\u0e4c .txd' }), h('p', { text: '\u0e14\u0e36\u0e07\u0e2a\u0e35\u0e2d\u0e2d\u0e01\u0e21\u0e32\u0e40\u0e1b\u0e47\u0e19\u0e23\u0e39\u0e1b PNG \u0e2b\u0e23\u0e37\u0e2d\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e23\u0e39\u0e1b\u0e2a\u0e35\u0e43\u0e2b\u0e21\u0e48\u0e40\u0e02\u0e49\u0e32\u0e44\u0e1b\u0e43\u0e19 TXD \u0e02\u0e2d\u0e07 GTA San Andreas' }),
    h('div', { class: 'row' }, btn('\u0e40\u0e1b\u0e34\u0e14\u0e44\u0e1f\u0e25\u0e4c .txd', 'open', 'primary', openDlg), btn('\u0e2a\u0e23\u0e49\u0e32\u0e07 TXD \u0e43\u0e2b\u0e21\u0e48', 'plus', '', newDlg)), h('p', { class: 'note', text: '\u0e25\u0e32\u0e01\u0e44\u0e1f\u0e25\u0e4c\u0e21\u0e32\u0e27\u0e32\u0e07\u0e1a\u0e19\u0e2b\u0e19\u0e49\u0e32\u0e19\u0e35\u0e49\u0e44\u0e14\u0e49 \u0e23\u0e2d\u0e07\u0e23\u0e31\u0e1a .txd \u0e41\u0e25\u0e30 .zip \u0e17\u0e35\u0e48\u0e21\u0e35 .txd \u0e2d\u0e22\u0e39\u0e48\u0e02\u0e49\u0e32\u0e07\u0e43\u0e19' }))); return; }
  const n = S.txd.textures.length;
  m.append(h('div', { id: 'filechip' }, h('span', { class: 'dot' + (S.dirty ? ' dirty' : '') }), h('span', { class: 'nm', text: S.name }), h('span', { class: 'meta', text: `\u00b7 ${n} \u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c \u00b7 RW ${RW.verString(S.txd.version)} \u00b7 ${S.txd.platform}` })),
    h('div', { class: 'bar2' }, btn('\u0e40\u0e1b\u0e34\u0e14\u0e44\u0e1f\u0e25\u0e4c\u0e2d\u0e37\u0e48\u0e19', 'open', '', openDlg, { style: 'height:36px;padding:0 12px;font-size:13px' }), btn('\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01', 'save', 'primary', saveDlg, { style: 'height:36px;padding:0 12px;font-size:13px' }),
      h('span', { style: 'flex:1' }), n ? h('button', { class: 'link', onclick: () => { S.sel = S.sel.size === n ? new Set() : new Set(S.txd.textures.map((_, i) => i)); render(); }, text: S.sel.size === n ? '\u0e25\u0e49\u0e32\u0e07\u0e17\u0e35\u0e48\u0e40\u0e25\u0e37\u0e2d\u0e01' : '\u0e40\u0e25\u0e37\u0e2d\u0e01\u0e17\u0e31\u0e49\u0e07\u0e2b\u0e21\u0e14' }) : null));
  if (!n) m.append(h('div', { id: 'empty' }, h('h2', { text: '\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e21\u0e35\u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c' }), h('p', { text: '\u0e01\u0e14 \u201c\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e2a\u0e35\u201d \u0e40\u0e1e\u0e37\u0e48\u0e2d\u0e40\u0e25\u0e37\u0e2d\u0e01\u0e23\u0e39\u0e1b\u0e2b\u0e25\u0e32\u0e22\u0e23\u0e39\u0e1b\u0e40\u0e02\u0e49\u0e32\u0e21\u0e32\u0e1e\u0e23\u0e49\u0e2d\u0e21\u0e01\u0e31\u0e19' })));
  const grid = h('div', { id: 'grid' });
  S.txd.textures.forEach((x, i) => {
    const c = info(x); const cv = h('canvas', { width: c.thumb ? c.thumb.w : 1, height: c.thumb ? c.thumb.h : 1 });
    if (c.thumb) cv.getContext('2d').putImageData(new ImageData(c.thumb.rgba, c.thumb.w, c.thumb.h), 0, 0);
    grid.append(h('div', { class: 'card' + (S.sel.has(i) ? ' sel' : '') },
      h('button', { class: 'tick', 'aria-label': '\u0e40\u0e25\u0e37\u0e2d\u0e01 ' + x.name, 'aria-pressed': S.sel.has(i), onclick: () => { S.sel.has(i) ? S.sel.delete(i) : S.sel.add(i); render(); } }, ic('check')),
      h('button', { class: 'thumb', 'aria-label': '\u0e14\u0e39 ' + x.name, onclick: () => viewDlg(i) }, cv),
      h('div', { class: 'cap' }, h('div', { class: 'n', text: x.name || '(\u0e44\u0e21\u0e48\u0e21\u0e35\u0e0a\u0e37\u0e48\u0e2d)' }),
        h('div', { class: 'i' }, c.avg ? h('span', { class: 'sw', style: `background:${hex(c.avg)}` }) : null, x.unsupported ? '\u0e44\u0e21\u0e48\u0e23\u0e2d\u0e07\u0e23\u0e31\u0e1a' : `${x.width}\u00d7${x.height} \u00b7 ${fmtLabel(x)}`))));
  });
  m.append(grid);
  const k = S.sel.size;
  bar.append(h('div', { class: 'in' }, btn(k ? `\u0e14\u0e36\u0e07\u0e2a\u0e35 (${k})` : '\u0e14\u0e36\u0e07\u0e2a\u0e35\u0e17\u0e31\u0e49\u0e07\u0e2b\u0e21\u0e14', 'down', '', extractSel, { disabled: !n }), btn('\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e2a\u0e35', 'plus', 'primary', () => { $('#fileImg').value = ''; $('#fileImg').click(); }),
    btn('', 'pen', 'sq', renameDlg, { disabled: k !== 1, 'aria-label': '\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e0a\u0e37\u0e48\u0e2d' }), btn('', 'trash', 'sq danger', deleteDlg, { disabled: !k, 'aria-label': '\u0e25\u0e1a' })));
}
function curTheme() { const t = document.documentElement.getAttribute('data-theme'); return t || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); }
function toggleTheme() { const t = curTheme() === 'dark' ? 'light' : 'dark'; document.documentElement.setAttribute('data-theme', t); lsSet('theme', t); render(); }

/* ---------- sheets ---------- */
function sheet(title, body, buttons, big) {
  closeSheet();
  const sh = h('div', { class: 'sheet' + (big ? ' big' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sh-h' }, h('h2', { text: title }), h('button', { class: 'ib', 'aria-label': '\u0e1b\u0e34\u0e14', onclick: closeSheet }, ic('close'))), h('div', { class: 'sh-b' }, body),
    buttons && buttons.length ? h('div', { class: 'sh-f' }, buttons.map(b => btn(b.label, b.icon, b.cls || '', async () => { const r = b.fn ? await b.fn() : undefined; if (r !== false) closeSheet(); }))) : null);
  const bg = h('div', { class: 'sheetbg', id: 'sheetbg', onmousedown: e => { if (e.target === bg) closeSheet(); } }, sh); document.body.append(bg);
  const f = sh.querySelector('input[type=text]'); if (f) f.focus({ preventScroll: true }); return sh;
}
let onClose = null;
function closeSheet() { const f = onClose; onClose = null; const s = $('#sheetbg'); if (s) s.remove(); if (f) f(); }
function ask(title, text, okLabel) { return new Promise(res => { let done = false; const fin = v => { if (!done) { done = true; res(v); } };
  sheet(title, [h('p', { text, style: 'margin:0' })], [{ label: '\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01', fn: () => fin(false) }, { label: okLabel, cls: 'primary', fn: () => fin(true) }]); onClose = () => fin(false); }); }
function seg(items, val, on) { const w = h('div', { class: 'seg' }); items.forEach(([v, l]) => w.append(h('button', { class: v === val ? 'on' : '', type: 'button', onclick: () => { [...w.children].forEach(b => b.classList.remove('on')); w.querySelector(`[data-v="${v}"]`).classList.add('on'); on(v); }, 'data-v': v, text: l }))); return w; }
function toggle(label, on, cb) { const i = h('input', { type: 'checkbox', checked: on, onchange: () => cb(i.checked) }); return h('label', { class: 'switch' }, h('span', { text: label }), i); }

function openDlg() { $('#fileTxd').value = ''; $('#fileTxd').click(); }
$('#fileTxd').addEventListener('change', e => { const f = e.target.files[0]; if (f) loadFile(f); });
async function newDlg() {
  if (S.dirty && S.txd && !await ask('\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e44\u0e14\u0e49\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01', '\u0e01\u0e32\u0e23\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e41\u0e1b\u0e25\u0e07\u0e17\u0e35\u0e48\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e08\u0e30\u0e2b\u0e32\u0e22\u0e16\u0e49\u0e32\u0e2a\u0e23\u0e49\u0e32\u0e07\u0e43\u0e2b\u0e21\u0e48', '\u0e2a\u0e23\u0e49\u0e32\u0e07\u0e43\u0e2b\u0e21\u0e48')) return;
  const inp = h('input', { type: 'text', value: 'newcar', maxlength: 24 });
  sheet('\u0e2a\u0e23\u0e49\u0e32\u0e07 TXD \u0e43\u0e2b\u0e21\u0e48', [h('div', { class: 'field' }, h('label', { text: '\u0e0a\u0e37\u0e48\u0e2d\u0e44\u0e1f\u0e25\u0e4c' }), inp), h('div', { class: 'note', text: '\u0e43\u0e0a\u0e49\u0e23\u0e39\u0e1b\u0e41\u0e1a\u0e1a\u0e02\u0e2d\u0e07 GTA San Andreas (RenderWare 3.6.0.3, D3D9)' })],
    [{ label: '\u0e2a\u0e23\u0e49\u0e32\u0e07', cls: 'primary', fn: () => { S.txd = newTxd(); S.name = safe(baseName(inp.value || 'newcar')) + '.txd'; S.dirty = false; S.sel = new Set(); S.undo = []; render(); } }]);
}
function saveDlg() {
  const inp = h('input', { type: 'text', value: baseName(S.name) });
  const go = async mode => { const nm = safe(baseName(inp.value || 'newcar')) + '.txd'; const bin = RW.write(S.txd);
    const ok = mode === 'zip' ? await saveFile(nm + '.zip', RW.zip([{ name: nm, data: bin }])) : await saveFile(nm + '.txt', bin);
    if (ok) { S.name = nm; S.dirty = false; render(); toast(mode === 'zip' ? `\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01 ${nm}.zip \u0e41\u0e25\u0e49\u0e27 \u0e41\u0e15\u0e01 zip \u0e08\u0e30\u0e44\u0e14\u0e49 ${nm}` : `\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01 ${nm}.txt \u0e41\u0e25\u0e49\u0e27 \u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e19\u0e32\u0e21\u0e2a\u0e01\u0e38\u0e25\u0e40\u0e1b\u0e47\u0e19 .txd`); } return ok; };
  sheet('\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01 TXD', [h('div', { class: 'field' }, h('label', { text: '\u0e0a\u0e37\u0e48\u0e2d\u0e44\u0e1f\u0e25\u0e4c' }), inp), h('div', { class: 'note', text: '\u0e40\u0e1a\u0e23\u0e32\u0e27\u0e4c\u0e40\u0e0b\u0e2d\u0e23\u0e4c\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e19\u0e32\u0e21\u0e2a\u0e01\u0e38\u0e25 .txd \u0e15\u0e23\u0e07 \u0e46 \u0e44\u0e21\u0e48\u0e44\u0e14\u0e49 \u0e08\u0e36\u0e07\u0e2b\u0e48\u0e2d\u0e21\u0e32\u0e40\u0e1b\u0e47\u0e19 zip (\u0e41\u0e19\u0e30\u0e19\u0e33) \u0e2b\u0e23\u0e37\u0e2d .txt \u0e17\u0e35\u0e48\u0e15\u0e49\u0e2d\u0e07\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e0a\u0e37\u0e48\u0e2d\u0e40\u0e2d\u0e07' })],
    [{ label: '\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01\u0e40\u0e1b\u0e47\u0e19 ZIP', icon: 'save', cls: 'primary', fn: () => go('zip') }, { label: '\u0e40\u0e1b\u0e47\u0e19 .txd.txt', fn: () => go('txt') }]);
}

/* ---------- view one texture ---------- */
function viewDlg(i) {
  const x = S.txd.textures[i]; if (!x) return;
  if (x.unsupported) { sheet(x.name, [h('p', { text: '\u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c\u0e19\u0e35\u0e49\u0e40\u0e1b\u0e47\u0e19\u0e41\u0e1e\u0e25\u0e15\u0e1f\u0e2d\u0e23\u0e4c\u0e21\u0e17\u0e35\u0e48\u0e40\u0e27\u0e2d\u0e23\u0e4c\u0e0a\u0e31\u0e19\u0e40\u0e27\u0e47\u0e1a\u0e22\u0e31\u0e07\u0e14\u0e39\u0e44\u0e21\u0e48\u0e44\u0e14\u0e49 (' + x.platform + ') \u0e41\u0e15\u0e48\u0e08\u0e30\u0e04\u0e07\u0e44\u0e27\u0e49\u0e15\u0e32\u0e21\u0e40\u0e14\u0e34\u0e21\u0e15\u0e2d\u0e19\u0e1a\u0e31\u0e19\u0e17\u0e36\u0e01' })], []); return; }
  const d = RW.decodeLevel(x, 0); const cv = h('canvas', { width: d.w, height: d.h }); cv.getContext('2d').putImageData(new ImageData(d.rgba, d.w, d.h), 0, 0);
  const avg = info(x).avg; const bytes = x.mips.reduce((a, m) => a + m.data.length, 0);
  const kv = (k, v) => h('div', {}, h('span', { text: k }), h('b', { text: v }));
  sheet(x.name, [h('div', { class: 'view' }, cv), h('div', { class: 'kv' }, kv('\u0e02\u0e19\u0e32\u0e14', `${d.w}\u00d7${d.h}`), kv('\u0e23\u0e39\u0e1b\u0e41\u0e1a\u0e1a', fmtLabel(x)), kv('\u0e21\u0e34\u0e1b\u0e41\u0e21\u0e1b', String(x.mips.length)), kv('\u0e02\u0e19\u0e32\u0e14\u0e44\u0e1f\u0e25\u0e4c', (bytes / 1024).toFixed(1) + ' KB'), kv('\u0e2a\u0e35\u0e40\u0e09\u0e25\u0e35\u0e48\u0e22', avg ? hex(avg) : '\u2013'), kv('\u0e2d\u0e31\u0e25\u0e1f\u0e32', x.hasAlpha ? '\u0e21\u0e35' : '\u0e44\u0e21\u0e48\u0e21\u0e35'))],
    [{ label: '\u0e14\u0e36\u0e07\u0e40\u0e1b\u0e47\u0e19 PNG', icon: 'down', cls: 'primary', fn: async () => { await saveFile(safe(x.name) + '.png', await pngBytes(d.rgba, d.w, d.h)); } }], true);
}

/* ---------- extract ---------- */
async function extractSel() {
  const list = (S.sel.size ? selTex() : S.txd.textures).filter(x => !x.unsupported); if (!list.length) { toast('\u0e44\u0e21\u0e48\u0e21\u0e35\u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c\u0e17\u0e35\u0e48\u0e14\u0e36\u0e07\u0e44\u0e14\u0e49'); return; }
  if (list.length === 1) { const d = RW.decodeLevel(list[0], 0); if (await saveFile(safe(list[0].name) + '.png', await pngBytes(d.rgba, d.w, d.h))) toast('\u0e14\u0e36\u0e07\u0e2a\u0e35\u0e41\u0e25\u0e49\u0e27'); return; }
  const bar = h('i'); const sh = sheet('\u0e01\u0e33\u0e25\u0e31\u0e07\u0e14\u0e36\u0e07\u0e2a\u0e35', [h('div', { class: 'prog' }, bar), h('div', { class: 'note', id: 'pt', text: `0 / ${list.length}` })], []);
  const files = []; const used = new Set();
  for (let i = 0; i < list.length; i++) { const x = list[i], d = RW.decodeLevel(x, 0); let nm = safe(x.name), b = nm, n = 1; while (used.has(nm.toLowerCase())) nm = b + '_' + n++; used.add(nm.toLowerCase());
    files.push({ name: nm + '.png', data: await pngBytes(d.rgba, d.w, d.h) }); bar.style.width = ((i + 1) / list.length * 100) + '%'; const pt = $('#pt'); if (pt) pt.textContent = `${i + 1} / ${list.length}`; await new Promise(r => setTimeout(r, 0)); }
  closeSheet(); if (await saveFile(safe(baseName(S.name) || 'textures') + '_colors.zip', RW.zip(files))) toast(`\u0e14\u0e36\u0e07\u0e2a\u0e35 ${files.length} \u0e23\u0e39\u0e1b\u0e41\u0e25\u0e49\u0e27`);
}

/* ---------- add colours ---------- */
$('#fileImg').addEventListener('change', e => { const fs = [...e.target.files]; if (fs.length) addDlg(fs); });
async function readImage(f) {
  const bmp = await createImageBitmap(f); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0);
  return { w: bmp.width, h: bmp.height, rgba: ctx.getImageData(0, 0, bmp.width, bmp.height).data };
}
function fitPow2(img) { const { w, h: hh, rgba } = img; const W = Math.min(4096, RW.nextPow2(w)), H = Math.min(4096, RW.nextPow2(hh)); return W === w && H === hh ? img : { w: W, h: H, rgba: RW.resizeRGBA(rgba, w, hh, W, H) }; }
function addDlg(files) {
  files = files.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const o = S.addOpt; const nameOf = f => (o.prefix + baseName(f.name)).replace(/\s+/g, '_').slice(0, 31);
  const chips = h('div', { class: 'chips' }); const draw = () => chips.replaceChildren(...files.map(f => h('span', { text: nameOf(f) })));
  const pre = h('input', { type: 'text', value: o.prefix, maxlength: 16, placeholder: '\u0e40\u0e0a\u0e48\u0e19 car_', oninput: () => { o.prefix = pre.value; draw(); } }); draw();
  const prog = h('div', { class: 'prog', hidden: true }, h('i'));
  if (!S.txd) S.txd = newTxd(), S.name = 'newcar.txd';
  sheet(`\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e2a\u0e35 ${files.length} \u0e23\u0e39\u0e1b`, [chips,
    h('div', { class: 'field' }, h('label', { text: '\u0e04\u0e33\u0e19\u0e33\u0e2b\u0e19\u0e49\u0e32\u0e0a\u0e37\u0e48\u0e2d (\u0e44\u0e21\u0e48\u0e43\u0e2a\u0e48\u0e01\u0e47\u0e44\u0e14\u0e49)' }), pre),
    h('div', { class: 'field' }, h('span', { class: 'lbl', text: '\u0e23\u0e39\u0e1b\u0e41\u0e1a\u0e1a\u0e1e\u0e34\u0e01\u0e40\u0e0b\u0e25' }), seg([['auto', '\u0e2d\u0e31\u0e15\u0e42\u0e19\u0e21\u0e31\u0e15\u0e34'], ['DXT1', 'DXT1'], ['DXT5', 'DXT5'], ['ARGB8888', '32 \u0e1a\u0e34\u0e15']], o.fmt, v => { o.fmt = v; })),
    h('div', { class: 'note', text: '\u0e2d\u0e31\u0e15\u0e42\u0e19\u0e21\u0e31\u0e15\u0e34: \u0e23\u0e39\u0e1b\u0e17\u0e35\u0e48\u0e21\u0e35\u0e2a\u0e48\u0e27\u0e19\u0e42\u0e1b\u0e23\u0e48\u0e07\u0e43\u0e2a\u0e43\u0e0a\u0e49 DXT5 \u0e17\u0e35\u0e48\u0e40\u0e2b\u0e25\u0e37\u0e2d\u0e43\u0e0a\u0e49 DXT1' }),
    h('div', { class: 'field' }, h('span', { class: 'lbl', text: '\u0e16\u0e49\u0e32\u0e0a\u0e37\u0e48\u0e2d\u0e0b\u0e49\u0e33\u0e01\u0e31\u0e1a\u0e17\u0e35\u0e48\u0e21\u0e35\u0e2d\u0e22\u0e39\u0e48' }), seg([['replace', '\u0e41\u0e17\u0e19\u0e17\u0e35\u0e48\u0e02\u0e2d\u0e07\u0e40\u0e14\u0e34\u0e21'], ['add', '\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e15\u0e48\u0e2d\u0e17\u0e49\u0e32\u0e22 _1']], o.same, v => { o.same = v; })),
    toggle('\u0e2a\u0e23\u0e49\u0e32\u0e07 mipmap', o.mips, v => { o.mips = v; }), h('div', { class: 'note', text: '\u0e23\u0e39\u0e1b\u0e17\u0e35\u0e48\u0e02\u0e19\u0e32\u0e14\u0e44\u0e21\u0e48\u0e43\u0e0a\u0e48 64/128/256/512 \u0e08\u0e30\u0e16\u0e39\u0e01\u0e22\u0e48\u0e2d\u0e02\u0e22\u0e32\u0e22\u0e43\u0e2b\u0e49\u0e2d\u0e31\u0e15\u0e42\u0e19\u0e21\u0e31\u0e15\u0e34' }), prog],
    [{ label: '\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01' }, { label: '\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e40\u0e02\u0e49\u0e32 TXD', icon: 'plus', cls: 'primary', fn: async () => { await runAdd(files, nameOf, prog); return true; } }]);
}
async function runAdd(files, nameOf, prog) {
  const o = S.addOpt, built = []; const plat = S.txd.platform || 'D3D9'; const fails = [];
  const wrap = h('div', { class: 'prog' }, h('i')); const sh = sheet('\u0e01\u0e33\u0e25\u0e31\u0e07\u0e40\u0e1e\u0e34\u0e48\u0e21\u0e2a\u0e35', [wrap, h('div', { class: 'note', id: 'pt' })], []);
  for (let i = 0; i < files.length; i++) {
    $('#pt') && ($('#pt').textContent = `${i + 1} / ${files.length} \u00b7 ${files[i].name}`); wrap.firstChild.style.width = (i / files.length * 100) + '%'; await new Promise(r => setTimeout(r, 0));
    try { const fit = fitPow2(await readImage(files[i])); let a = false; for (let j = 3; j < fit.rgba.length; j += 4) if (fit.rgba[j] < 255) { a = true; break; }
      const fmt = o.fmt === 'auto' ? (a ? 'DXT5' : 'DXT1') : o.fmt;
      built.push(RW.build(nameOf(files[i]), '', fit.rgba, fit.w, fit.h, { fmt, platform: plat, mipmaps: o.mips, lib: S.txd.lib })); }
    catch (err) { fails.push(files[i].name); }
  }
  let added = 0, replaced = 0;
  commit(() => {
    const idxOf = new Map(S.txd.textures.map((x, i) => [x.name.toLowerCase(), i])); const used = new Set(idxOf.keys()); const newSel = [];
    for (const t of built) {
      const k = t.name.toLowerCase();
      if (o.same === 'replace' && idxOf.has(k)) { const i = idxOf.get(k), old = S.txd.textures[i]; t.name = old.name; t.mask = old.mask; t.filter = old.filter; t.uAddr = old.uAddr; t.vAddr = old.vAddr; S.txd.textures[i] = t; newSel.push(i); replaced++; }
      else { t.name = uniqueName(t.name, used); used.add(t.name.toLowerCase()); S.txd.textures.push(t); idxOf.set(t.name.toLowerCase(), S.txd.textures.length - 1); newSel.push(S.txd.textures.length - 1); added++; }
    }
    S.sel = new Set(newSel);
  });
  closeSheet(); toast(`\u0e40\u0e1e\u0e34\u0e48\u0e21 ${added} \u00b7 \u0e41\u0e17\u0e19\u0e17\u0e35\u0e48 ${replaced}` + (fails.length ? ` \u00b7 \u0e2d\u0e48\u0e32\u0e19\u0e44\u0e21\u0e48\u0e44\u0e14\u0e49 ${fails.length}: ${fails.slice(0, 2).join(', ')}` : ''));
}

/* ---------- rename / delete ---------- */
function renameDlg() {
  const i = [...S.sel][0], x = S.txd.textures[i]; const inp = h('input', { type: 'text', value: x.name, maxlength: 31 });
  sheet('\u0e40\u0e1b\u0e25\u0e35\u0e48\u0e22\u0e19\u0e0a\u0e37\u0e48\u0e2d\u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c', [h('div', { class: 'field' }, h('label', { text: '\u0e0a\u0e37\u0e48\u0e2d (\u0e2a\u0e39\u0e07\u0e2a\u0e38\u0e14 31 \u0e15\u0e31\u0e27\u0e2d\u0e31\u0e01\u0e29\u0e23)' }), inp)], [{ label: '\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01' }, { label: '\u0e15\u0e31\u0e49\u0e07\u0e0a\u0e37\u0e48\u0e2d', cls: 'primary', fn: () => { const n = inp.value.trim(); if (!n) return false; commit(() => { S.txd.textures[i] = { ...x, name: n }; }); } }]);
}
function deleteDlg() {
  const k = S.sel.size; sheet(`\u0e25\u0e1a ${k} \u0e40\u0e17\u0e47\u0e01\u0e0b\u0e4c\u0e40\u0e08\u0e2d\u0e23\u0e4c?`, [h('p', { style: 'margin:0', text: selTex().map(x => x.name).slice(0, 8).join(', ') + (k > 8 ? ` \u0e41\u0e25\u0e30\u0e2d\u0e35\u0e01 ${k - 8}` : '') }), h('div', { class: 'note', text: '\u0e01\u0e14\u0e22\u0e49\u0e2d\u0e19\u0e01\u0e25\u0e31\u0e1a\u0e14\u0e49\u0e32\u0e19\u0e1a\u0e19\u0e40\u0e1e\u0e37\u0e48\u0e2d\u0e01\u0e39\u0e49\u0e04\u0e37\u0e19\u0e44\u0e14\u0e49' })],
    [{ label: '\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01' }, { label: '\u0e25\u0e1a', icon: 'trash', cls: 'danger', fn: () => { commit(() => { const rm = S.sel; S.txd.textures = S.txd.textures.filter((_, i) => !rm.has(i)); S.sel = new Set(); }); } }]);
}

/* ---------- drag & drop, keys, boot ---------- */
let dn = 0;
addEventListener('dragenter', e => { if (![...(e.dataTransfer ? e.dataTransfer.types : [])].includes('Files')) return; dn++; if (!$('#drop')) document.body.append(h('div', { id: 'drop', text: '\u0e27\u0e32\u0e07\u0e44\u0e1f\u0e25\u0e4c\u0e17\u0e35\u0e48\u0e19\u0e35\u0e48' })); });
addEventListener('dragleave', () => { dn = Math.max(0, dn - 1); if (!dn) { const d = $('#drop'); if (d) d.remove(); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dn = 0; const d = $('#drop'); if (d) d.remove(); const fs = [...(e.dataTransfer.files || [])]; if (!fs.length) return;
  const imgs = fs.filter(f => /^image\//.test(f.type)); if (imgs.length && S.txd) addDlg(imgs); else loadFile(fs[0]); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !/INPUT/.test((e.target || {}).tagName || '')) { e.preventDefault(); undo(); } });
addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
const th = lsGet('theme', ''); if (th) document.documentElement.setAttribute('data-theme', th);
render();
})();
