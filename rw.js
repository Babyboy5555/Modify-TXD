/* RenderWare TXD reader/writer for the web.
   Re-implementation of the TXD handling used by Magic.TXD 1.1 (PC D3D8 / D3D9 native textures).
   Other platforms (PS2, Xbox, PSP, GameCube, mobile) are kept byte-for-byte but cannot be previewed. */
const RW = (() => {
  'use strict';
  const C_STRUCT = 1, C_STRING = 2, C_EXT = 3, C_TEXNATIVE = 0x15, C_TXD = 0x16;
  const PLAT_D3D8 = 8, PLAT_D3D9 = 9;
  const RF = { PAL4: 0x4000, PAL8: 0x2000, MIP: 0x8000, AUTOMIP: 0x1000, FMT: 0x0F00 };
  const FOURCC = { DXT1: 0x31545844, DXT2: 0x32545844, DXT3: 0x33545844, DXT4: 0x34545844, DXT5: 0x35545844 };
  const FILTERS = ['none', 'nearest', 'linear', 'mip nearest', 'mip linear', 'linear mip nearest', 'linear mip linear'];
  const ADDRS = ['none', 'wrap', 'mirror', 'clamp', 'border'];

  /* ---------- version helpers ---------- */
  function decodeLib(lib) {
    if (lib & 0xFFFF0000) {
      const ver = (((lib >>> 14) & 0x3FF00) + 0x30000) | ((lib >>> 16) & 0x3F);
      return { version: ver, build: lib & 0xFFFF };
    }
    return { version: (lib << 8) | 0, build: 0, old: true };
  }
  function encodeLib(ver, build) {
    return ((((ver - 0x30000) & 0x3FF00) << 14) | ((ver & 0x3F) << 16) | (build & 0xFFFF)) >>> 0;
  }
  function verString(v) { return [(v >> 16) & 0xFF, (v >> 12) & 0xF, (v >> 8) & 0xF, v & 0xFF].join('.'); }
  function parseVerString(s) {
    const p = s.trim().split('.').map(x => parseInt(x, 10));
    if (p.length !== 4 || p.some(isNaN)) return null;
    return (p[0] << 16) | (p[1] << 12) | (p[2] << 8) | p[3];
  }
  /* Version set table (versionsets.dat from the original installer) */
  function parseVersionSets(text) {
    const sets = []; let set = null, plat = null;
    for (let line of text.replace(/^\ufeff/, '').split(/\r?\n/)) {
      line = line.trim();
      if (!line || line[0] === '#') continue;
      const m = /^(\w+)\((.*)\)$/.exec(line);
      if (!m) { if (/^(RWVERMIN|RWVERMAX|RWBUILD)$/.test(line)) { /* empty value */ } continue; }
      const k = m[1], v = m[2];
      if (k === 'SET') { set = { name: v, disp: v, icon: null, platforms: [] }; sets.push(set); }
      else if (k === 'DISPNAME') set.disp = v;
      else if (k === 'ICONNAME') set.icon = v;
      else if (k === 'PLATFORM') { plat = { platform: v, ver: null, build: 0xFFFF, min: null, max: null, types: [] }; set.platforms.push(plat); }
      else if (k === 'RWVER') plat.ver = parseVerString(v);
      else if (k === 'RWBUILD') plat.build = parseInt(v, 10);
      else if (k === 'RWVERMIN') plat.min = parseVerString(v);
      else if (k === 'RWVERMAX') plat.max = parseVerString(v);
      else if (k === 'DATATYPE') plat.types = v.split(',').map(s => s.trim());
    }
    return sets;
  }

  /* ---------- low-level byte helpers ---------- */
  const enc = new TextEncoder();
  function cat(parts) {
    let n = 0; for (const p of parts) n += p.length;
    const o = new Uint8Array(n); let i = 0;
    for (const p of parts) { o.set(p, i); i += p.length; }
    return o;
  }
  function u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; }
  function u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; }
  function chunk(type, payload, lib) { return cat([u32(type), u32(payload.length), u32(lib), payload]); }
  function cstr(s, n) { const b = new Uint8Array(n); const e = enc.encode(s).subarray(0, n - 1); b.set(e); return b; }
  function readCstr(u8, off, n) { let s = ''; for (let i = 0; i < n && u8[off + i]; i++) s += String.fromCharCode(u8[off + i]); return s; }

  /* ---------- pixel formats ---------- */
  const FMT = {
    DXT1: { bpp: 4, comp: true, d3d9: FOURCC.DXT1, nib: 0x0200, blk: 8, depth: 16 },
    DXT3: { bpp: 8, comp: true, d3d9: FOURCC.DXT3, nib: 0x0300, blk: 16, depth: 32 },
    DXT5: { bpp: 8, comp: true, d3d9: FOURCC.DXT5, nib: 0x0300, blk: 16, depth: 32 },
    ARGB8888: { bpp: 32, d3d9: 21, nib: 0x0500, depth: 32, alpha: true },
    RGB888: { bpp: 32, d3d9: 22, nib: 0x0600, depth: 32 },
    RGB565: { bpp: 16, d3d9: 23, nib: 0x0200, depth: 16 },
    ARGB1555: { bpp: 16, d3d9: 25, nib: 0x0100, depth: 16, alpha: true },
    XRGB1555: { bpp: 16, d3d9: 24, nib: 0x0A00, depth: 16 },
    ARGB4444: { bpp: 16, d3d9: 26, nib: 0x0300, depth: 16, alpha: true },
    LUM8: { bpp: 8, d3d9: 50, nib: 0x0400, depth: 8 },
    PAL8: { bpp: 8, pal: 8, nib: 0x0500, depth: 8, alpha: true },
    PAL4: { bpp: 4, pal: 4, nib: 0x0500, depth: 4, alpha: true },
    RGB888_24: { bpp: 24, d3d9: 20, nib: 0x0600, depth: 24 },
  };
  function levelSize(fmt, w, h) {
    const f = FMT[fmt];
    if (f.comp) return Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * f.blk;
    if (f.pal === 4) return (w * h + 1) >> 1;
    return w * h * (f.bpp >> 3);
  }

  /* ---------- parse ---------- */
  function readHdr(dv, off) {
    if (off + 12 > dv.byteLength) return null;
    return { type: dv.getUint32(off, true), size: dv.getUint32(off + 4, true), lib: dv.getUint32(off + 8, true), start: off + 12 };
  }
  function parse(arrayBuffer, log) {
    log = log || (() => {});
    const u8 = new Uint8Array(arrayBuffer), dv = new DataView(arrayBuffer);
    const root = readHdr(dv, 0);
    if (!root || root.type !== C_TXD) throw new Error('Not a RenderWare texture dictionary (missing 0x16 chunk).');
    const v = decodeLib(root.lib);
    const txd = { lib: root.lib, version: v.version, build: v.build, deviceId: 0, textures: [], ext: new Uint8Array(0) };
    let off = root.start; const end = Math.min(root.start + root.size, u8.length);
    let count = 0, first = true;
    while (off + 12 <= end) {
      const h = readHdr(dv, off);
      const cend = Math.min(h.start + h.size, end);
      if (h.type === C_STRUCT && first) {
        count = dv.getUint16(h.start, true);
        if (h.size >= 4) txd.deviceId = dv.getUint16(h.start + 2, true);
        first = false;
      } else if (h.type === C_TEXNATIVE) {
        const raw = u8.slice(off, cend);
        try { txd.textures.push(parseNative(raw, h)); }
        catch (e) { log('warn', 'Texture #' + txd.textures.length + ': ' + e.message); txd.textures.push(rawTexture(raw, h, 'Texture' + txd.textures.length)); }
      } else if (h.type === C_EXT) { txd.ext = u8.slice(h.start, cend); }
      off = cend;
    }
    if (count && count !== txd.textures.length) log('warn', `TXD header says ${count} textures, found ${txd.textures.length}.`);
    return txd;
  }
  function rawTexture(raw, h, fallbackName) {
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let name = fallbackName, mask = '', platformId = 0;
    // walk children: struct -> platform id; string chunks -> names
    let off = 12, strs = [];
    while (off + 12 <= raw.length) {
      const c = readHdr(dv, off);
      if (c.type === C_STRUCT && !platformId && c.size >= 4) platformId = dv.getUint32(c.start, true);
      if (c.type === C_STRING) strs.push(readCstr(raw, c.start, c.size));
      off = c.start + c.size;
    }
    if (strs[0]) name = strs[0]; if (strs[1]) mask = strs[1];
    const pn = platformId === 0x00325350 ? 'PS2' : platformId === 5 ? 'XBOX' : 'UNSUPPORTED(' + platformId + ')';
    return { name, mask, platform: pn, raw, unsupported: true, width: 0, height: 0, mips: [], fmt: null, filter: 0, uAddr: 0, vAddr: 0, lib: h.lib };
  }
  function parseNative(raw, h) {
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const st = readHdr(dv, 12);
    if (!st || st.type !== C_STRUCT) throw new Error('missing struct');
    let p = st.start;
    const platformId = dv.getUint32(p, true);
    if (platformId !== PLAT_D3D8 && platformId !== PLAT_D3D9) return rawTexture(raw, h, 'Texture');
    p += 4;
    const filter = raw[p], uAddr = raw[p + 1] & 0xF, vAddr = raw[p + 1] >> 4; p += 4;
    const name = readCstr(raw, p, 32); p += 32;
    const mask = readCstr(raw, p, 32); p += 32;
    const rasterFormat = dv.getUint32(p, true); p += 4;
    const X = dv.getUint32(p, true); p += 4;
    const width = dv.getUint16(p, true), height = dv.getUint16(p + 2, true); p += 4;
    const depth = raw[p], mipCount = raw[p + 1], rasterType = raw[p + 2], last = raw[p + 3]; p += 4;
    let fmt, hasAlpha, d3dFormat = 0, compression = 0, flags = 0;
    if (platformId === PLAT_D3D9) {
      d3dFormat = X; flags = last; hasAlpha = !!(flags & 1);
      if (rasterFormat & RF.PAL8) fmt = 'PAL8';
      else if (rasterFormat & RF.PAL4) fmt = 'PAL4';
      else if (d3dFormat === FOURCC.DXT1) fmt = 'DXT1';
      else if (d3dFormat === FOURCC.DXT2 || d3dFormat === FOURCC.DXT3) fmt = 'DXT3';
      else if (d3dFormat === FOURCC.DXT4 || d3dFormat === FOURCC.DXT5) fmt = 'DXT5';
      else fmt = ({ 21: 'ARGB8888', 22: 'RGB888', 20: 'RGB888_24', 23: 'RGB565', 24: 'XRGB1555', 25: 'ARGB1555', 26: 'ARGB4444', 50: 'LUM8' })[d3dFormat];
      if (!fmt) fmt = fmtFromRaster(rasterFormat, depth);
    } else {
      hasAlpha = !!X; compression = last;
      if (rasterFormat & RF.PAL8) fmt = 'PAL8';
      else if (rasterFormat & RF.PAL4) fmt = 'PAL4';
      else if (compression === 1) fmt = 'DXT1';
      else if (compression === 2 || compression === 3) fmt = 'DXT3';
      else if (compression === 4 || compression === 5) fmt = 'DXT5';
      else fmt = fmtFromRaster(rasterFormat, depth);
    }
    if (!fmt) throw new Error('unknown pixel format (raster 0x' + rasterFormat.toString(16) + ')');
    let palette = null;
    if (FMT[fmt].pal) {
      const n = FMT[fmt].pal === 8 ? 256 : 32;
      palette = raw.slice(p, p + n * 4); p += n * 4;
    }
    const mips = []; let w = width, hh = height;
    for (let i = 0; i < mipCount; i++) {
      if (p + 4 > raw.length) throw new Error('truncated mipmap data');
      const sz = dv.getUint32(p, true); p += 4;
      if (p + sz > raw.length) throw new Error('truncated mipmap data');
      mips.push({ w, h: hh, data: raw.slice(p, p + sz) }); p += sz;
      w = Math.max(1, w >> 1); hh = Math.max(1, hh >> 1);
    }
    return { name, mask, platform: platformId === PLAT_D3D9 ? 'D3D9' : 'D3D8', fmt, width, height, depth, rasterFormat, rasterType,
      hasAlpha, d3dFormat, compression, flags, filter, uAddr, vAddr, palette, mips, lib: h.lib, ext: extOf(raw, dv, p) };
  }
  function extOf(raw, dv, p) {
    // everything after the texture struct is the native extension chunk(s)
    const st = readHdr(dv, 12); const e = st.start + st.size;
    return raw.slice(Math.min(e, raw.length));
  }
  function fmtFromRaster(rf, depth) {
    switch (rf & RF.FMT) {
      case 0x0100: return 'ARGB1555'; case 0x0200: return 'RGB565'; case 0x0300: return 'ARGB4444';
      case 0x0400: return 'LUM8'; case 0x0500: return 'ARGB8888';
      case 0x0600: return depth === 24 ? 'RGB888_24' : 'RGB888'; case 0x0A00: return 'XRGB1555';
    }
    return null;
  }

  /* ---------- decode to RGBA ---------- */
  function c565(v, o, a) {
    const r = (v >> 11) & 31, g = (v >> 5) & 63, b = v & 31;
    o[0] = (r << 3) | (r >> 2); o[1] = (g << 2) | (g >> 4); o[2] = (b << 3) | (b >> 2); o[3] = a;
  }
  function decodeDXT(data, w, h, kind) {
    const out = new Uint8ClampedArray(w * h * 4);
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
    const blkSize = kind === 1 ? 8 : 16; const col = new Uint8Array(16), a8 = new Uint8Array(8);
    let p = 0;
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++, p += blkSize) {
      const co = kind === 1 ? p : p + 8;
      const c0 = data[co] | (data[co + 1] << 8), c1 = data[co + 2] | (data[co + 3] << 8);
      c565(c0, col.subarray(0, 4), 255); c565(c1, col.subarray(4, 8), 255);
      if (kind !== 1 || c0 > c1) {
        for (let k = 0; k < 3; k++) { col[8 + k] = (2 * col[k] + col[4 + k]) / 3 | 0; col[12 + k] = (col[k] + 2 * col[4 + k]) / 3 | 0; }
        col[11] = 255; col[15] = 255;
      } else {
        for (let k = 0; k < 3; k++) { col[8 + k] = (col[k] + col[4 + k]) >> 1; col[12 + k] = 0; }
        col[11] = 255; col[15] = 0;
      }
      const idx = data[co + 4] | (data[co + 5] << 8) | (data[co + 6] << 16) | (data[co + 7] << 24);
      if (kind === 5) {
        const e0 = data[p], e1 = data[p + 1]; a8[0] = e0; a8[1] = e1;
        if (e0 > e1) for (let k = 1; k < 7; k++) a8[1 + k] = ((7 - k) * e0 + k * e1) / 7 | 0;
        else { for (let k = 1; k < 5; k++) a8[1 + k] = ((5 - k) * e0 + k * e1) / 5 | 0; a8[6] = 0; a8[7] = 255; }
      }
      for (let py = 0; py < 4; py++) for (let px = 0; px < 4; px++) {
        const x = bx * 4 + px, y = by * 4 + py; if (x >= w || y >= h) continue;
        const i = py * 4 + px, ci = (idx >>> (2 * i)) & 3, o = (y * w + x) * 4;
        out[o] = col[ci * 4]; out[o + 1] = col[ci * 4 + 1]; out[o + 2] = col[ci * 4 + 2];
        if (kind === 1) out[o + 3] = col[ci * 4 + 3];
        else if (kind === 3) { const v = (data[p + (i >> 1)] >> ((i & 1) * 4)) & 15; out[o + 3] = v * 17; }
        else {
          const bitpos = i * 3, bi = p + 2 + (bitpos >> 3);
          const bits = data[bi] | ((data[bi + 1] || 0) << 8);
          out[o + 3] = a8[(bits >> (bitpos & 7)) & 7];
        }
      }
    }
    return out;
  }
  function decodeLevel(tex, level) {
    const m = tex.mips[level]; if (!m) return null;
    const { w, h, data } = m; const f = FMT[tex.fmt];
    let out;
    if (tex.fmt === 'DXT1') out = decodeDXT(data, w, h, 1);
    else if (tex.fmt === 'DXT3') out = decodeDXT(data, w, h, 3);
    else if (tex.fmt === 'DXT5') out = decodeDXT(data, w, h, 5);
    else {
      out = new Uint8ClampedArray(w * h * 4); const n = w * h;
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        switch (tex.fmt) {
          case 'ARGB8888': out[o] = data[i * 4 + 2]; out[o + 1] = data[i * 4 + 1]; out[o + 2] = data[i * 4]; out[o + 3] = data[i * 4 + 3]; break;
          case 'RGB888': out[o] = data[i * 4 + 2]; out[o + 1] = data[i * 4 + 1]; out[o + 2] = data[i * 4]; out[o + 3] = 255; break;
          case 'RGB888_24': out[o] = data[i * 3 + 2]; out[o + 1] = data[i * 3 + 1]; out[o + 2] = data[i * 3]; out[o + 3] = 255; break;
          case 'RGB565': c565(dv.getUint16(i * 2, true), out.subarray(o, o + 4), 255); break;
          case 'ARGB1555': case 'XRGB1555': {
            const v = dv.getUint16(i * 2, true), r = (v >> 10) & 31, g = (v >> 5) & 31, b = v & 31;
            out[o] = (r << 3) | (r >> 2); out[o + 1] = (g << 3) | (g >> 2); out[o + 2] = (b << 3) | (b >> 2);
            out[o + 3] = tex.fmt === 'XRGB1555' ? 255 : (v & 0x8000 ? 255 : 0); break; }
          case 'ARGB4444': {
            const v = dv.getUint16(i * 2, true);
            out[o] = ((v >> 8) & 15) * 17; out[o + 1] = ((v >> 4) & 15) * 17; out[o + 2] = (v & 15) * 17; out[o + 3] = ((v >> 12) & 15) * 17; break; }
          case 'LUM8': out[o] = out[o + 1] = out[o + 2] = data[i]; out[o + 3] = 255; break;
          case 'PAL8': { const k = data[i] * 4; out[o] = tex.palette[k]; out[o + 1] = tex.palette[k + 1]; out[o + 2] = tex.palette[k + 2]; out[o + 3] = tex.palette[k + 3]; break; }
          case 'PAL4': { const b = data[i >> 1]; const k = ((i & 1) ? b >> 4 : b & 15) * 4; out[o] = tex.palette[k]; out[o + 1] = tex.palette[k + 1]; out[o + 2] = tex.palette[k + 2]; out[o + 3] = tex.palette[k + 3]; break; }
        }
      }
    }
    return { w, h, rgba: out };
  }

  /* ---------- encode from RGBA ---------- */
  function encDXTBlock(px, kind, out, o) {
    // px: 16 RGBA pixels (Uint8ClampedArray 64)
    let cs = o; let hasA = false;
    if (kind === 5 || kind === 3) cs = o + 8;
    // alpha part
    if (kind === 3) {
      for (let i = 0; i < 8; i++) out[o + i] = ((px[(i * 2) * 4 + 3] * 15 + 127) / 255 | 0) | ((((px[(i * 2 + 1) * 4 + 3] * 15 + 127) / 255) | 0) << 4);
    } else if (kind === 5) {
      let mn = 255, mx = 0; for (let i = 0; i < 16; i++) { const a = px[i * 4 + 3]; if (a < mn) mn = a; if (a > mx) mx = a; }
      const a0 = mx, a1 = mn; out[o] = a0; out[o + 1] = a1;
      const tab = new Float32Array(8); tab[0] = a0; tab[1] = a1;
      if (a0 > a1) for (let k = 1; k < 7; k++) tab[1 + k] = ((7 - k) * a0 + k * a1) / 7;
      else { for (let k = 1; k < 5; k++) tab[1 + k] = ((5 - k) * a0 + k * a1) / 5; tab[6] = 0; tab[7] = 255; }
      let bits = 0n;
      for (let i = 0; i < 16; i++) {
        const a = px[i * 4 + 3]; let best = 0, bd = 1e9;
        for (let k = 0; k < 8; k++) { const d = Math.abs(tab[k] - a); if (d < bd) { bd = d; best = k; } }
        bits |= BigInt(best) << BigInt(i * 3);
      }
      for (let i = 0; i < 6; i++) out[o + 2 + i] = Number((bits >> BigInt(i * 8)) & 0xFFn);
    }
    if (kind === 1) for (let i = 0; i < 16; i++) if (px[i * 4 + 3] < 128) hasA = true;
    // colour: principal axis fit
    let mr = 0, mg = 0, mb = 0, n = 0;
    for (let i = 0; i < 16; i++) { if (kind === 1 && px[i * 4 + 3] < 128) continue; mr += px[i * 4]; mg += px[i * 4 + 1]; mb += px[i * 4 + 2]; n++; }
    let c0 = 0, c1 = 0;
    if (n) {
      mr /= n; mg /= n; mb /= n;
      let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
      for (let i = 0; i < 16; i++) { if (kind === 1 && px[i * 4 + 3] < 128) continue; const r = px[i * 4] - mr, g = px[i * 4 + 1] - mg, b = px[i * 4 + 2] - mb; cxx += r * r; cxy += r * g; cxz += r * b; cyy += g * g; cyz += g * b; czz += b * b; }
      let ax = 1, ay = 1, az = 1;
      for (let it = 0; it < 5; it++) { const x = cxx * ax + cxy * ay + cxz * az, y = cxy * ax + cyy * ay + cyz * az, z = cxz * ax + cyz * ay + czz * az; const l = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) || 1; ax = x / l; ay = y / l; az = z / l; }
      let tmin = 1e9, tmax = -1e9, pmin = null, pmax = null;
      for (let i = 0; i < 16; i++) { if (kind === 1 && px[i * 4 + 3] < 128) continue; const t = (px[i * 4] - mr) * ax + (px[i * 4 + 1] - mg) * ay + (px[i * 4 + 2] - mb) * az; if (t < tmin) { tmin = t; pmin = i; } if (t > tmax) { tmax = t; pmax = i; } }
      const to565 = i => ((px[i * 4] >> 3) << 11) | ((px[i * 4 + 1] >> 2) << 5) | (px[i * 4 + 2] >> 3);
      c0 = to565(pmax); c1 = to565(pmin);
    }
    if (hasA) { if (c0 > c1) { const t = c0; c0 = c1; c1 = t; } }       // 3-colour + transparent
    else { if (c0 < c1) { const t = c0; c0 = c1; c1 = t; } if (c0 === c1 && kind === 1) { /* solid: 4-colour mode needs c0>c1 */ if (c0 < 0xFFFF) c0++; else c1--; } }
    out[cs] = c0 & 255; out[cs + 1] = c0 >> 8; out[cs + 2] = c1 & 255; out[cs + 3] = c1 >> 8;
    const pal = new Uint8Array(16); c565(c0, pal.subarray(0, 4), 255); c565(c1, pal.subarray(4, 8), 255);
    let nc = 4;
    if (c0 > c1) { for (let k = 0; k < 3; k++) { pal[8 + k] = (2 * pal[k] + pal[4 + k]) / 3 | 0; pal[12 + k] = (pal[k] + 2 * pal[4 + k]) / 3 | 0; } }
    else { for (let k = 0; k < 3; k++) pal[8 + k] = (pal[k] + pal[4 + k]) >> 1; nc = 3; }
    let idx = 0;
    for (let i = 0; i < 16; i++) {
      let best = 0;
      if (hasA && px[i * 4 + 3] < 128) best = 3;
      else {
        let bd = 1e9;
        for (let k = 0; k < nc; k++) { const dr = px[i * 4] - pal[k * 4], dg = px[i * 4 + 1] - pal[k * 4 + 1], db = px[i * 4 + 2] - pal[k * 4 + 2]; const d = dr * dr + dg * dg + db * db; if (d < bd) { bd = d; best = k; } }
      }
      idx |= best << (2 * i);
    }
    out[cs + 4] = idx & 255; out[cs + 5] = (idx >> 8) & 255; out[cs + 6] = (idx >> 16) & 255; out[cs + 7] = (idx >>> 24) & 255;
  }
  function encodeDXT(rgba, w, h, kind) {
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2), bs = kind === 1 ? 8 : 16;
    const out = new Uint8Array(bw * bh * bs), px = new Uint8ClampedArray(64);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      for (let py = 0; py < 4; py++) for (let pxx = 0; pxx < 4; pxx++) {
        const x = Math.min(w - 1, bx * 4 + pxx), y = Math.min(h - 1, by * 4 + py), s = (y * w + x) * 4, d = (py * 4 + pxx) * 4;
        px[d] = rgba[s]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s + 2]; px[d + 3] = rgba[s + 3];
      }
      encDXTBlock(px, kind, out, (by * bw + bx) * bs);
    }
    return out;
  }
  function encodeRaw(rgba, w, h, fmt) {
    const n = w * h, f = FMT[fmt]; const out = new Uint8Array(n * (f.bpp >> 3)); const dv = new DataView(out.buffer);
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
      switch (fmt) {
        case 'ARGB8888': out[i * 4] = b; out[i * 4 + 1] = g; out[i * 4 + 2] = r; out[i * 4 + 3] = a; break;
        case 'RGB888': out[i * 4] = b; out[i * 4 + 1] = g; out[i * 4 + 2] = r; out[i * 4 + 3] = 255; break;
        case 'RGB888_24': out[i * 3] = b; out[i * 3 + 1] = g; out[i * 3 + 2] = r; break;
        case 'RGB565': dv.setUint16(i * 2, ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3), true); break;
        case 'ARGB1555': dv.setUint16(i * 2, (a >= 128 ? 0x8000 : 0) | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3), true); break;
        case 'XRGB1555': dv.setUint16(i * 2, 0x8000 | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3), true); break;
        case 'ARGB4444': dv.setUint16(i * 2, ((a >> 4) << 12) | ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4), true); break;
        case 'LUM8': out[i] = (r * 77 + g * 150 + b * 29) >> 8; break;
      }
    }
    return out;
  }
  /* median-cut palette (256 colours, keeps alpha) */
  function buildPalette(rgba, nColors) {
    const cnt = new Map();
    for (let i = 0; i < rgba.length; i += 4) { const k = ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | rgba[i + 3]) >>> 0; cnt.set(k, (cnt.get(k) || 0) + 1); }
    let boxes = [Array.from(cnt, ([k, c]) => ({ r: k >>> 24, g: (k >>> 16) & 255, b: (k >>> 8) & 255, a: k & 255, c }))];
    while (boxes.length < nColors) {
      let bi = -1, br = -1, bc = 0;
      boxes.forEach((bx, i) => {
        if (bx.length < 2) return;
        const rg = ['r', 'g', 'b', 'a'].map(ch => { let mn = 255, mx = 0; for (const p of bx) { if (p[ch] < mn) mn = p[ch]; if (p[ch] > mx) mx = p[ch]; } return mx - mn; });
        const m = Math.max(...rg); if (m > br) { br = m; bi = i; bc = rg.indexOf(m); }
      });
      if (bi < 0) break;
      const ch = ['r', 'g', 'b', 'a'][bc]; const bx = boxes[bi].sort((p, q) => p[ch] - q[ch]);
      let tot = 0; for (const p of bx) tot += p.c; let acc = 0, cut = 1;
      for (let i = 0; i < bx.length - 1; i++) { acc += bx[i].c; if (acc >= tot / 2) { cut = i + 1; break; } cut = i + 1; }
      boxes.splice(bi, 1, bx.slice(0, cut), bx.slice(cut));
    }
    const pal = new Uint8Array(nColors * 4);
    boxes.forEach((bx, i) => { let r = 0, g = 0, b = 0, a = 0, t = 0; for (const p of bx) { r += p.r * p.c; g += p.g * p.c; b += p.b * p.c; a += p.a * p.c; t += p.c; } pal.set([Math.round(r / t), Math.round(g / t), Math.round(b / t), Math.round(a / t)], i * 4); });
    return pal;
  }
  function indexImage(rgba, pal, w, h) {
    const out = new Uint8Array(w * h), cache = new Map(), n = pal.length >> 2;
    for (let i = 0; i < w * h; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3], key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      let k = cache.get(key);
      if (k === undefined) {
        let bd = 1e18; k = 0;
        for (let j = 0; j < n; j++) { const dr = r - pal[j * 4], dg = g - pal[j * 4 + 1], db = b - pal[j * 4 + 2], da = a - pal[j * 4 + 3]; const d = dr * dr + dg * dg + db * db + da * da; if (d < bd) { bd = d; k = j; } }
        cache.set(key, k);
      }
      out[i] = k;
    }
    return out;
  }

  /* ---------- image ops ---------- */
  function boxDown(rgba, w, h) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1), out = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const x0 = Math.min(w - 1, x * 2), x1 = Math.min(w - 1, x * 2 + 1), y0 = Math.min(h - 1, y * 2), y1 = Math.min(h - 1, y * 2 + 1);
      for (let c = 0; c < 4; c++) out[(y * nw + x) * 4 + c] = (rgba[(y0 * w + x0) * 4 + c] + rgba[(y0 * w + x1) * 4 + c] + rgba[(y1 * w + x0) * 4 + c] + rgba[(y1 * w + x1) * 4 + c] + 2) >> 2;
    }
    return { w: nw, h: nh, rgba: out };
  }
  function resizeRGBA(rgba, w, h, nw, nh) {
    // bilinear / area-ish resample (premultiplied by alpha to avoid dark fringes)
    const out = new Uint8ClampedArray(nw * nh * 4);
    const sx = w / nw, sy = h / nh;
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const fx = Math.max(0, (x + 0.5) * sx - 0.5), fy = Math.max(0, (y + 0.5) * sy - 0.5);
      const x0 = Math.min(w - 1, fx | 0), y0 = Math.min(h - 1, fy | 0), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
      let r = 0, g = 0, b = 0, a = 0;
      for (const [xx, yy, wt] of [[x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)], [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty]]) {
        const i = (yy * w + xx) * 4, al = rgba[i + 3] * wt; r += rgba[i] * al; g += rgba[i + 1] * al; b += rgba[i + 2] * al; a += al;
      }
      const o = (y * nw + x) * 4;
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a; } else out[o + 3] = 0;
    }
    return out;
  }
  const isPow2 = n => n > 0 && (n & (n - 1)) === 0;
  const nextPow2 = n => { let p = 1; while (p < n) p <<= 1; return p; };

  /* ---------- build texture from RGBA ---------- */
  /* opts: platform ('D3D9'|'D3D8'), fmt, mipmaps (bool), maxMips, filter, uAddr, vAddr, lib */
  function build(name, mask, rgba, w, h, o) {
    const fmt = o.fmt || 'ARGB8888';
    let cur = { w, h, rgba };
    const levels = [cur];
    if (o.mipmaps) { const maxL = o.maxMips || 99; while ((cur.w > 1 || cur.h > 1) && levels.length < maxL) { cur = boxDown(cur.rgba, cur.w, cur.h); levels.push(cur); } }
    let palette = null;
    if (fmt === 'PAL8') palette = buildPalette(levels[0].rgba, 256);
    const mips = levels.map(L => {
      let data;
      if (fmt === 'DXT1') data = encodeDXT(L.rgba, L.w, L.h, 1);
      else if (fmt === 'DXT3') data = encodeDXT(L.rgba, L.w, L.h, 3);
      else if (fmt === 'DXT5') data = encodeDXT(L.rgba, L.w, L.h, 5);
      else if (fmt === 'PAL8') data = indexImage(L.rgba, palette, L.w, L.h);
      else data = encodeRaw(L.rgba, L.w, L.h, fmt);
      return { w: L.w, h: L.h, data };
    });
    let hasAlpha = false; for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 255) { hasAlpha = true; break; }
    const f = FMT[fmt]; const plat = o.platform || 'D3D9';
    let nib = f.nib;
    if (fmt === 'DXT1' && hasAlpha) nib = 0x0100;
    let rasterFormat = nib | (levels.length > 1 ? RF.MIP : 0) | (f.pal === 8 ? RF.PAL8 : 0) | (o.autoMip ? RF.AUTOMIP : 0);
    const tex = { name, mask: mask || '', platform: plat, fmt, width: w, height: h, depth: f.depth, rasterFormat, rasterType: 4, hasAlpha,
      d3dFormat: f.d3d9 || 0, compression: fmt === 'DXT1' ? 1 : fmt === 'DXT3' ? 3 : fmt === 'DXT5' ? 5 : 0,
      flags: (hasAlpha ? 1 : 0) | (f.comp ? 8 : 0), filter: o.filter == null ? 6 : o.filter, uAddr: o.uAddr == null ? 1 : o.uAddr, vAddr: o.vAddr == null ? 1 : o.vAddr,
      palette, mips, lib: o.lib, ext: new Uint8Array(0) };
    if (fmt === 'PAL8') tex.d3dFormat = 0;
    return tex;
  }

  function encodeLevel(fmt, rgba, w, h, palette) {
    if (fmt === 'DXT1') return encodeDXT(rgba, w, h, 1);
    if (fmt === 'DXT3') return encodeDXT(rgba, w, h, 3);
    if (fmt === 'DXT5') return encodeDXT(rgba, w, h, 5);
    if (fmt === 'PAL8') return indexImage(rgba, palette, w, h);
    return encodeRaw(rgba, w, h, fmt);
  }
  /* ---------- write ---------- */
  function writeNative(t, lib) {
    if (t.unsupported) return t.raw;
    const pid = t.platform === 'D3D8' ? PLAT_D3D8 : PLAT_D3D9;
    const fmtDef = FMT[t.fmt];
    const hdr = new Uint8Array(4 + 4 + 32 + 32 + 4 + 4 + 4 + 4);
    const dv = new DataView(hdr.buffer); let p = 0;
    dv.setUint32(p, pid, true); p += 4;
    hdr[p] = t.filter; hdr[p + 1] = (t.uAddr & 15) | ((t.vAddr & 15) << 4); p += 4;
    hdr.set(cstr(t.name, 32), p); p += 32; hdr.set(cstr(t.mask || '', 32), p); p += 32;
    let rf = t.rasterFormat & ~(RF.MIP | RF.PAL4 | RF.PAL8); // recompute structural flags
    rf |= (t.mips.length > 1 ? RF.MIP : 0) | (fmtDef.pal === 8 ? RF.PAL8 : fmtDef.pal === 4 ? RF.PAL4 : 0);
    dv.setUint32(p, rf >>> 0, true); p += 4;
    if (pid === PLAT_D3D9) dv.setUint32(p, t.d3dFormat >>> 0, true); else dv.setUint32(p, t.hasAlpha ? 1 : 0, true); p += 4;
    dv.setUint16(p, t.mips[0].w, true); dv.setUint16(p + 2, t.mips[0].h, true); p += 4;
    hdr[p] = t.depth; hdr[p + 1] = t.mips.length; hdr[p + 2] = t.rasterType || 4;
    hdr[p + 3] = pid === PLAT_D3D9 ? ((t.hasAlpha ? 1 : 0) | (fmtDef.comp ? 8 : 0) | (t.flags & 4)) : t.compression; p += 4;
    const parts = [hdr]; if (t.palette) parts.push(t.palette);
    for (const m of t.mips) { parts.push(u32(m.data.length), m.data); }
    return cat([chunk(C_TEXNATIVE, cat([chunk(C_STRUCT, cat(parts), lib), t.ext && t.ext.length ? t.ext : chunk(C_EXT, new Uint8Array(0), lib)]), lib)]);
  }
  function write(txd) {
    const lib = txd.lib;
    const devId = txd.deviceId;
    const kids = [chunk(C_STRUCT, cat([u16(txd.textures.length), u16(devId)]), lib)];
    for (const t of txd.textures) kids.push(writeNative(t, lib));
    kids.push(chunk(C_EXT, txd.ext || new Uint8Array(0), lib));
    return chunk(C_TXD, cat(kids), lib);
  }
  /* ---------- CRC32 + ZIP (store) for \u201cExport all\u201d ---------- */
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zip(files) { // files: [{name, data:Uint8Array}]
    const loc = [], cen = []; let off = 0;
    for (const f of files) {
      const nm = enc.encode(f.name), crc = crc32(f.data);
      const lh = cat([u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(f.data.length), u32(f.data.length), u16(nm.length), u16(0), nm, f.data]);
      cen.push(cat([u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(f.data.length), u32(f.data.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), nm]));
      loc.push(lh); off += lh.length;
    }
    const cd = cat(cen);
    return cat([...loc, cd, u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(off), u16(0)]);
  }

  return { parse, write, decodeLevel, build, resizeRGBA, boxDown, FMT, FILTERS, ADDRS, levelSize, decodeLib, encodeLib, verString, parseVerString,
    parseVersionSets, isPow2, nextPow2, zip, encodeDXT, decodeDXT, buildPalette, encodeLevel };
})();
if (typeof module !== 'undefined') module.exports = RW;
