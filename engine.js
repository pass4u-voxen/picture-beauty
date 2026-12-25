/* 사진 진단·보정 엔진. 화면(app.js)과 워커, Node 시험에서 같은 코드를 쓴다.
   이미지는 모두 {w, h, data: Uint8ClampedArray(RGBA)} 꼴이다. */
(function EngineFactory(root) {
  "use strict";
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

  /* ---------- 기본값 ---------- */
  const BANDS = [["r", 0], ["o", 30], ["y", 58], ["g", 120], ["b", 212], ["p", 290]];
  const GEO = { rot: 0, pv: 0, ph: 0, asp: "orig", zoom: 0, cx: 0, cy: 0 };
  const TONE = {
    exp: 0, hi: 0, sh: 0, con: 0, blk: 0, wht: 0, cla: 0, shp: 0, lo: 0, up: 0,
    tmp: 0, tint: 0, vib: 0, sat: 0,
    nr: 0, grain: 0, vig: 0, fade: 0, film: 0, blur: 0,
  };
  for (const [k] of BANDS) TONE["h_" + k] = TONE["s_" + k] = TONE["l_" + k] = 0;
  /* 사진마다 찾아낸 빛샘 지도와 얼굴 자리에 매여 있어 다른 사진으로 복사하지 않는 값 */
  const OWN = { leak: 0, halo: 0, face: 0 };
  const DEFAULTS = Object.assign({}, GEO, TONE, OWN, { bw: 0, amt: 100, look: "" });

  /* ---------- 작은 도구 ---------- */
  function boxBlur(src, w, h, r) {
    r = Math.max(1, Math.round(r));
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const o = y * w; let s = 0, n = 0;
      for (let x = 0; x < Math.min(r, w); x++) { s += src[o + x]; n++; }
      for (let x = 0; x < w; x++) {
        if (x + r < w) { s += src[o + x + r]; n++; }
        if (x - r - 1 >= 0) { s -= src[o + x - r - 1]; n--; }
        tmp[o + x] = s / n;
      }
    }
    const sum = new Float64Array(w); let n = 0;
    for (let y = 0; y < Math.min(r, h); y++) { n++; for (let x = 0; x < w; x++) sum[x] += tmp[y * w + x]; }
    for (let y = 0; y < h; y++) {
      if (y + r < h) { n++; const o = (y + r) * w; for (let x = 0; x < w; x++) sum[x] += tmp[o + x]; }
      if (y - r - 1 >= 0) { n--; const o = (y - r - 1) * w; for (let x = 0; x < w; x++) sum[x] -= tmp[o + x]; }
      const o = y * w; for (let x = 0; x < w; x++) out[o + x] = sum[x] / n;
    }
    return out;
  }
  function shrink(src, w, h, f) {
    const sw = Math.max(1, Math.floor(w / f)), sh = Math.max(1, Math.floor(h / f)), out = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let s = 0, n = 0;
      for (let j = y * f; j < Math.min(h, y * f + f); j++) for (let i = x * f; i < Math.min(w, x * f + f); i++) { s += src[j * w + i]; n++; }
      out[y * sw + x] = s / n;
    }
    return { d: out, w: sw, h: sh };
  }
  /* 경계를 지키는 흐림(guided filter). 할로가 거의 생기지 않게 밝은 곳과 어두운 곳을 나눈다. */
  function guided(I, p, w, h, r, eps, f) {
    f = Math.max(1, f | 0);
    const gi = f > 1 ? shrink(I, w, h, f) : { d: I, w, h }, gp = p === I ? gi : f > 1 ? shrink(p, w, h, f) : { d: p, w, h };
    const sw = gi.w, sh = gi.h, N = sw * sh, rr = Math.max(1, r / f), a = gi.d, b = gp.d;
    const ii = new Float32Array(N), ip = new Float32Array(N);
    for (let i = 0; i < N; i++) { ii[i] = a[i] * a[i]; ip[i] = a[i] * b[i]; }
    const mi = boxBlur(a, sw, sh, rr), mp = p === I ? mi : boxBlur(b, sw, sh, rr);
    const mii = boxBlur(ii, sw, sh, rr), mip = p === I ? mii : boxBlur(ip, sw, sh, rr);
    const A = new Float32Array(N), B = new Float32Array(N);
    for (let i = 0; i < N; i++) { const v = mii[i] - mi[i] * mi[i], c = mip[i] - mi[i] * mp[i]; A[i] = c / (v + eps); B[i] = mp[i] - A[i] * mi[i]; }
    const ma = boxBlur(A, sw, sh, rr), mb = boxBlur(B, sw, sh, rr), out = new Float32Array(w * h);
    if (f === 1) { for (let i = 0; i < N; i++) out[i] = ma[i] * I[i] + mb[i]; return out; }
    for (let y = 0; y < h; y++) {
      const fy = clamp((y + 0.5) / f - 0.5, 0, sh - 1), y0 = fy | 0, y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = clamp((x + 0.5) / f - 0.5, 0, sw - 1), x0 = fx | 0, x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const i00 = y0 * sw + x0, i10 = y0 * sw + x1, i01 = y1 * sw + x0, i11 = y1 * sw + x1;
        out[y * w + x] = (ma[i00] * w00 + ma[i10] * w10 + ma[i01] * w01 + ma[i11] * w11) * I[y * w + x]
          + mb[i00] * w00 + mb[i10] * w10 + mb[i01] * w01 + mb[i11] * w11;
      }
    }
    return out;
  }
  function gray(img) {
    const n = img.w * img.h, d = img.data, L = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = luma(d[j], d[j + 1], d[j + 2]) / 255;
    return L;
  }

  /* ---------- 1. 구도: 회전·원근·자르기 ---------- */
  const ASP = { orig: 0, "1:1": 1, "4:5": 4 / 5, "3:4": 3 / 4, "3:2": 3 / 2, "16:9": 16 / 9, "9:16": 9 / 16 };
  function geometry(sw, sh, p) {
    const L = Math.max(sw, sh), W = sw / L, H = sh / L;
    const t = -p.rot * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), kv = p.pv / 100 * 0.55, kh = p.ph / 100 * 0.55;
    const map = (x, y) => { const q = 1 + kv * y + kh * x, a = x / q, b = y / q; return [a * c - b * s, a * s + b * c]; };
    const ok = (x, y) => { const m = map(x, y); return Math.abs(m[0]) <= W / 2 + 1e-6 && Math.abs(m[1]) <= H / 2 + 1e-6; };
    const asp = ASP[p.asp] || W / H, uw = asp >= 1 ? 1 : asp, uh = asp >= 1 ? 1 / asp : 1;
    const fits = (k, x, y) => ok(x - uw * k / 2, y - uh * k / 2) && ok(x + uw * k / 2, y - uh * k / 2) && ok(x - uw * k / 2, y + uh * k / 2) && ok(x + uw * k / 2, y + uh * k / 2);
    const search = (f, hi) => { let lo = 0; if (f(hi)) return hi; for (let i = 0; i < 26; i++) { const m = (lo + hi) / 2; if (f(m)) lo = m; else hi = m; } return lo; };
    const k = search((v) => fits(v, 0, 0), 2) / (1 + p.zoom / 50);
    const ox = Math.abs(p.cx) / 100 * search((v) => fits(k, Math.sign(p.cx) * v, 0), 1) * Math.sign(p.cx);
    const oy = Math.abs(p.cy) / 100 * search((v) => fits(k, ox, Math.sign(p.cy) * v), 1) * Math.sign(p.cy);
    return {
      cw: uw * k, ch: uh * k, identity: !p.rot && !p.pv && !p.ph && !p.zoom && !ASP[p.asp],
      /* 결과의 0~1 좌표를 원본의 0~1 좌표(긴 변 기준)로 */
      toSrc: (u, v) => { const m = map((u - 0.5) * uw * k + ox, (v - 0.5) * uh * k + oy); return [m[0] + W / 2, m[1] + H / 2]; },
      /* 원본 좌표(긴 변 기준)를 결과의 0~1 좌표로 */
      toOut: (x, y) => { x -= W / 2; y -= H / 2; const a = x * c + y * s, b = y * c - x * s, q = 1 / (1 - kv * b - kh * a); return [(a * q - ox) / (uw * k) + 0.5, (b * q - oy) / (uh * k) + 0.5]; },
    };
  }
  function warp(img, p) {
    const g = geometry(img.w, img.h, p);
    if (g.identity) return img;
    const L = Math.max(img.w, img.h), w = Math.max(8, Math.round(g.cw * L)), h = Math.max(8, Math.round(g.ch * L));
    const out = new Uint8ClampedArray(w * h * 4), d = img.data, sw = img.w, sh = img.h;
    for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
      const m = g.toSrc((x + 0.5) / w, (y + 0.5) / h);
      const fx = clamp(m[0] * L - 0.5, 0, sw - 1), fy = clamp(m[1] * L - 0.5, 0, sh - 1);
      const x0 = fx | 0, y0 = fy | 0, x1 = x0 < sw - 1 ? x0 + 1 : x0, y1 = y0 < sh - 1 ? y0 + 1 : y0, tx = fx - x0, ty = fy - y0;
      const a = (y0 * sw + x0) * 4, b = (y0 * sw + x1) * 4, c = (y1 * sw + x0) * 4, e = (y1 * sw + x1) * 4;
      const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, we = tx * ty;
      out[o] = d[a] * wa + d[b] * wb + d[c] * wc + d[e] * we;
      out[o + 1] = d[a + 1] * wa + d[b + 1] * wb + d[c + 1] * wc + d[e + 1] * we;
      out[o + 2] = d[a + 2] * wa + d[b + 2] * wb + d[c + 2] * wc + d[e + 2] * we;
      out[o + 3] = 255;
    }
    return { w, h, data: out };
  }

  /* ---------- 2~5. 밝기 → 대비 → 색 → 마무리 ---------- */
  const NOAMT = { bw: 1 };
  function effective(p) {
    const k = p.amt / 100, q = Object.assign({}, p);
    if (k !== 1) for (const n in TONE) if (!NOAMT[n]) q[n] = p[n] * k;
    return q;
  }
  function denoise(img, amt) {
    const { w, h, data: d } = img, n = w * h, s = Math.max(w, h) / 1000, L = gray(img), cr = new Float32Array(n), cb = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) { cr[i] = d[j] / 255 - L[i]; cb[i] = d[j + 2] / 255 - L[i]; }
    const L2 = guided(L, L, w, h, Math.max(2, 2.4 * s), Math.pow(0.012 + amt * 0.17, 2), 1);
    const f = Math.max(1, Math.round(2 * s)), cr2 = guided(L2, cr, w, h, 7 * s, 0.002, f), cb2 = guided(L2, cb, w, h, 7 * s, 0.002, f);
    const out = new Uint8ClampedArray(n * 4), m = Math.min(1, amt * 1.4), k = Math.min(1, 0.35 + amt);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const l = L[i] + (L2[i] - L[i]) * k, a = cr[i] + (cr2[i] - cr[i]) * m, b = cb[i] + (cb2[i] - cb[i]) * m;
      out[j] = (l + a) * 255; out[j + 2] = (l + b) * 255;
      out[j + 1] = (l - (0.2126 * a + 0.0722 * b) / 0.7152) * 255; out[j + 3] = 255;
    }
    return { w, h, data: out };
  }
  function hash(x, y) { let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967295; }

  function tone(img, params, faces) {
    const p = effective(params), pc = (k) => p[k] / 100;
    if (p.nr > 0) img = denoise(img, pc("nr"));
    const { w, h, data: d } = img, n = w * h, scale = Math.max(w, h) / 1000, out = new Uint8ClampedArray(n * 4);
    /* 노출과 화이트밸런스: 흰색은 흰색으로 남는 곡선 */
    const ev = Math.pow(2, pc("exp") * 2.4 / 2.2), t = pc("tmp"), ti = pc("tint");
    let g = [1 + 0.44 * t + 0.11 * ti, 1 - 0.28 * ti, 1 - 0.48 * t + 0.11 * ti];
    const gl = luma(g[0], g[1], g[2]), g0 = Math.min(g[0], g[1], g[2]), ke = ev * g0 / gl; g = g.map((v) => v / g0);
    /* 뿌연 바닥(lo)과 비어 있는 밝은 끝(up)을 먼저 잘라 내 전체 범위를 넓힌다. 색도 함께 넓어진다 */
    const lo = pc("lo") * 0.7, span = Math.max(0.16, 1 - lo - pc("up") * 0.75);
    /* 흰색이 물든 사진은 부족한 색을 채워야 흰색으로 돌아온다. 이미 하얀 곳은 넘치지 않고 하얗게 남는다 */
    const wb = (k, v) => 0.7 * Math.min(1, k * v) + 0.3 * k * v / (1 + (k - 1) * v);
    const lut = g.map((k) => { const a = new Float32Array(256); for (let i = 0; i < 256; i++) { const v = clamp((wb(k, i / 255) - lo) / span, 0, 1); a[i] = ke * v / (1 + (ke - 1) * v); } return a; });
    const L = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = luma(lut[0][d[j]], lut[1][d[j + 1]], lut[2][d[j + 2]]);
    const needBase = p.sh || p.hi || p.cla, base = needBase ? guided(L, L, w, h, 26 * scale, 0.006, Math.max(1, Math.round(3 * scale))) : L;
    const sh = pc("sh"), hi = pc("hi"), cla = pc("cla"), con = pc("con"), ks = sh > 0 ? 2.5 : 0.9, kh = hi < 0 ? 1.6 : 0.9;
    const bp = pc("blk") * 0.16, wp = pc("wht") * 0.2, fade = pc("fade"), film = pc("film");
    const sat = pc("sat"), vib = pc("vib"), bw = pc("bw");
    let hsl = false; const HB = BANDS.map(([k, c]) => { const o = { c, h: pc("h_" + k) * 0.5, s: pc("s_" + k), l: pc("l_" + k) }; if (o.h || o.s || o.l) hsl = true; return o; });
    const needHue = hsl || vib;
    const vig = pc("vig"), grain = pc("grain"), gs = Math.max(1, 1.25 * scale), cx = w / 2, cy = h / 2, rm = Math.hypot(cx, cy);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      let r = lut[0][d[j]], gg = lut[1][d[j + 1]], b = lut[2][d[j + 2]];
      const l = L[i]; let x = l;
      if (needBase) {
        const bs = clamp(base[i], 0, 1), ib = 1 - bs;
        const nb = bs + sh * ks * bs * ib * ib * ib + hi * kh * ib * bs * bs * bs;
        x = nb + (l - base[i]) * (1 + cla * 1.3 * 4 * bs * ib) * Math.sqrt(clamp(nb / (bs + 0.02), 0.6, 2.8));
      }
      if (bp || wp) x = (x - bp) / (1 - bp - wp);
      x = clamp(x, 0, 1);
      if (con) x += con * 0.95 * x * (1 - x) * (2 * x - 1) * 1.05;
      /* 색 성분은 밝기를 올린 만큼 전부 따라 올리지 않아 형광색을 막는다 */
      const q = x / Math.max(l, 0.012); let k = q > 1 ? Math.min(0.4 + 0.6 * q, 2.1) : 0.15 + 0.85 * q;
      let cr = r - l, cg = gg - l, cb = b - l;
      if (needHue) {
        const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), c = mx - mn, s0 = mx > 0.001 ? c / mx : 0;
        let hue = 0;
        if (c > 0.001) { hue = mx === r ? ((gg - b) / c) : mx === gg ? 2 + (b - r) / c : 4 + (r - gg) / c; hue *= 60; if (hue < 0) hue += 360; }
        if (vib) { const skin = hue > 8 && hue < 48 ? 0.45 : 1; k *= 1 + vib * 0.95 * (vib > 0 ? Math.pow(1 - s0, 1.2) * skin : 1); }
        if (hsl && c > 0.004) {
          let a = HB.length - 1; for (let z = 0; z < HB.length; z++) if (hue >= HB[z].c) a = z;
          const A = HB[a], B = HB[(a + 1) % HB.length], span = (B.c - A.c + 360) % 360, u = ((hue - A.c + 360) % 360) / span, v = u * u * (3 - 2 * u);
          const hs = (A.h + (B.h - A.h) * v), ss = A.s + (B.s - A.s) * v, ls = A.l + (B.l - A.l) * v, m = Math.min(1, s0 * 2.4);
          k *= Math.max(0, 1 + ss * (ss > 0 ? 0.8 : 1)); x = clamp(x + ls * 0.3 * m * (ls > 0 ? 1 - x : x), 0, 1);
          if (hs) { const co = Math.cos(hs), si = Math.sin(hs) * 0.57735, q1 = (1 - co) / 3, a1 = co + q1, b1 = q1 - si, c1 = q1 + si;
            const nr = cr * a1 + cg * b1 + cb * c1, ng = cr * c1 + cg * a1 + cb * b1, nb = cr * b1 + cg * c1 + cb * a1; cr = nr; cg = ng; cb = nb; }
        }
      }
      k *= Math.max(0, 1 + sat) * (1 - bw);
      if (fade) x = fade * 0.13 + x * (1 - fade * 0.19);
      r = x + cr * k; gg = x + cg * k; b = x + cb * k;
      if (film) { const lo = (1 - x) * (1 - x), up = x * (1.15 - x) * 1.6; r += film * (0.07 * up - 0.012 * lo); gg += film * (0.026 * up + 0.004 * lo); b += film * (-0.075 * up + 0.022 * lo); }
      const M = Math.max(r, gg, b), m0 = Math.min(r, gg, b);
      if (M > 1 && M > x) { const f = (1 - Math.min(x, 0.999)) / (M - Math.min(x, 0.999)); r = x + (r - x) * f; gg = x + (gg - x) * f; b = x + (b - x) * f; }
      if (m0 < 0 && x > 0) { const f = x / (x - m0); r = x + (r - x) * Math.min(1, f); gg = x + (gg - x) * Math.min(1, f); b = x + (b - x) * Math.min(1, f); }
      out[j] = r * 255 + 0.5; out[j + 1] = gg * 255 + 0.5; out[j + 2] = b * 255 + 0.5; out[j + 3] = 255;
    }
    const res = { w, h, data: out };
    if (faces && faces.length && p.face > 0) { let s = 0; for (let i = 0; i < n; i += 7) s += luma(out[i * 4], out[i * 4 + 1], out[i * 4 + 2]); retouch(res, faces, p.face / 100, s / Math.ceil(n / 7) / 255, d); }
    if (p.shp > 0) sharpen(res, pc("shp"), scale);
    if (p.blur > 0) dream(res, pc("blur"), scale);
    if (vig || grain) for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j += 4) {
      let v = 1, e = 0;
      if (vig) { const q = Math.hypot(x - cx, y - cy) / rm; v = 1 - vig * 0.75 * Math.pow(q, 2.6); }
      if (grain) {
        const gx = x / gs, gy = y / gs, a = gx | 0, b = gy | 0, z = hash(a, b) + hash(a + 7919, b) + hash(a, b + 6133) - 1.5;
        const l = luma(out[j], out[j + 1], out[j + 2]) / 255; e = z * grain * 78 * (0.35 + 2.6 * l * (1 - l));
      }
      out[j] = out[j] * v + e; out[j + 1] = out[j + 1] * v + e; out[j + 2] = out[j + 2] * v + e;
    }
    return res;
  }
  function sharpen(img, amt, scale) {
    const { w, h, data: d } = img, L = gray(img), B = boxBlur(boxBlur(L, w, h, Math.max(1, 1.2 * scale)), w, h, Math.max(1, 1.2 * scale));
    for (let i = 0, j = 0; i < w * h; i++, j += 4) { let e = L[i] - B[i]; const a = Math.abs(e); e *= a < 0.008 ? 0 : amt * 1.8; e = clamp(e, -0.11, 0.11) * 255; d[j] += e; d[j + 1] += e; d[j + 2] += e; }
  }
  function dream(img, amt, scale) {
    const { w, h, data: d } = img, n = w * h, r = Math.max(1, 9 * scale);
    for (let c = 0; c < 3; c++) {
      const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = d[i * 4 + c] / 255;
      const b = boxBlur(boxBlur(a, w, h, r), w, h, r);
      for (let i = 0; i < n; i++) { const sc = 1 - (1 - a[i]) * (1 - b[i] * 0.55); d[i * 4 + c] = (a[i] * (1 - amt) + (0.55 * b[i] + 0.45 * sc) * amt) * 255; }
    }
  }

  /* ---------- 지우개: 주변에서 가장 닮은 자리를 옮겨 와 경계 색을 맞춘다 ---------- */
  function strokeDist(pts, x, y) {
    let m = 1e9;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[i + 1] || a, dx = b[0] - a[0], dy = b[1] - a[1], q = dx * dx + dy * dy;
      const t = q ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / q, 0, 1) : 0, v = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
      if (v < m) m = v;
    }
    return m;
  }
  function makeHeal(img, pts, r) {
    /* pts, r: 긴 변을 1로 본 좌표 */
    const L = Math.max(img.w, img.h), W = img.w, H = img.h, d = img.data, P = pts.map((a) => [a[0] * L, a[1] * L]), R = Math.max(2, r * L);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const a of P) { x0 = Math.min(x0, a[0]); x1 = Math.max(x1, a[0]); y0 = Math.min(y0, a[1]); y1 = Math.max(y1, a[1]); }
    x0 -= R; y0 -= R; x1 += R; y1 += R;
    const step = Math.max(1, Math.round(R / 7)), ring = [], inner = [], m = Math.max(3, R * 0.45);
    for (let y = Math.floor(y0 - m); y <= y1 + m; y += step) for (let x = Math.floor(x0 - m); x <= x1 + m; x += step) {
      const q = strokeDist(P, x, y);
      if (q <= R) inner.push([x, y]); else if (q <= R + m && x >= 0 && y >= 0 && x < W && y < H) ring.push([x, y]);
    }
    if (ring.length < 6) return null;
    const thin = (a, n) => { const k = Math.max(1, Math.floor(a.length / n)); return a.filter((_, i) => i % k === 0); };
    const rs = thin(ring, 260), ins = thin(inner, 90), size = Math.max(x1 - x0, y1 - y0);
    const cost = (dx, dy, best) => {
      for (const [x, y] of ins) { const a = x + dx, b = y + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue; if (a < 0 || b < 0 || a >= W || b >= H || strokeDist(P, a, b) < R) return Infinity; }
      let s = 0, k = 0; const lim = best * rs.length;
      for (const [x, y] of rs) {
        const a = x + dx, b = y + dy; if (a < 0 || b < 0 || a >= W || b >= H) { s += 5000; k++; continue; }
        const i = (y * W + x) * 4, j = (b * W + a) * 4, e = d[i] - d[j], f = d[i + 1] - d[j + 1], g = d[i + 2] - d[j + 2]; s += e * e + f * f + g * g; k++;
        if (s > lim) return Infinity;
      }
      return s / k + Math.hypot(dx, dy) / L * 60;
    };
    let best = Infinity, bx = 0, by = 0;
    const tryAt = (a, b) => { a = Math.round(a); b = Math.round(b); const c = cost(a, b, best); if (c < best) { best = c; bx = a; by = b; } };
    const minD = 2 * R + 2;
    for (let q = minD; q < Math.max(minD * 6, size * 1.8, L * 0.35); q *= 1.16) { const na = 36; for (let a = 0; a < na; a++) tryAt(Math.cos(a / na * 6.2832) * q, Math.sin(a / na * 6.2832) * q); }
    if (best === Infinity) return null;
    for (let st = Math.max(2, R / 3); st >= 1; st /= 2) { const ox = bx, oy = by; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) tryAt(ox + i * st, oy + j * st); }
    /* 경계 색 차이를 안쪽으로 부드럽게 번지게(라플라스) */
    const gw = clamp(Math.round((x1 - x0) / 3), 6, 56), gh = clamp(Math.round((y1 - y0) / 3), 6, 56), N = gw * gh;
    const fix = new Uint8Array(N), G = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
    let av = [0, 0, 0], cnt = 0;
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const px = Math.round(x0 + (x + 0.5) / gw * (x1 - x0)), py = Math.round(y0 + (y + 0.5) / gh * (y1 - y0)), qx = px + bx, qy = py + by, i = y * gw + x;
      if (strokeDist(P, px, py) >= R * 0.9 && px >= 1 && py >= 1 && px < W - 1 && py < H - 1 && qx >= 1 && qy >= 1 && qx < W - 1 && qy < H - 1) {
        fix[i] = 1; cnt++;
        for (let c = 0; c < 3; c++) { let s = 0; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) s += d[((py + v) * W + px + u) * 4 + c] - d[((qy + v) * W + qx + u) * 4 + c]; G[c][i] = clamp(s / 9, -60, 60); av[c] += G[c][i]; }
      }
    }
    for (let c = 0; c < 3; c++) {
      const a = cnt ? av[c] / cnt : 0, A = G[c]; for (let i = 0; i < N; i++) if (!fix[i]) A[i] = a;
      for (let it = 0; it < 160; it++) for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const i = y * gw + x; if (fix[i]) continue; A[i] = (A[y * gw + Math.max(0, x - 1)] + A[y * gw + Math.min(gw - 1, x + 1)] + A[Math.max(0, y - 1) * gw + x] + A[Math.min(gh - 1, y + 1) * gw + x]) / 4; }
    }
    return { pts, r, dx: bx / L, dy: by / L, box: [x0 / L, y0 / L, x1 / L, y1 / L], gw, gh, g: G.map((a) => Array.from(a, (v) => Math.round(v))) };
  }
  function applyHeals(img, heals) {
    if (!heals || !heals.length) return img;
    const L = Math.max(img.w, img.h), W = img.w, H = img.h, out = { w: W, h: H, data: new Uint8ClampedArray(img.data) };
    for (const q of heals) {
      const d = out.data, P = q.pts.map((a) => [a[0] * L, a[1] * L]), R = Math.max(2, q.r * L), [a0, b0, a1, b1] = q.box.map((v) => v * L);
      const X0 = Math.max(0, Math.floor(a0)), Y0 = Math.max(0, Math.floor(b0)), X1 = Math.min(W, Math.ceil(a1) + 1), Y1 = Math.min(H, Math.ceil(b1) + 1), bw = X1 - X0;
      if (bw <= 0 || Y1 <= Y0) continue;
      const buf = new Float32Array(bw * (Y1 - Y0) * 4);
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) {
        const ds = strokeDist(P, x, y); if (ds > R) continue;
        const al = clamp((R - ds) / Math.max(1, R * 0.16), 0, 1), sx = clamp(Math.round(x + q.dx * L), 0, W - 1), sy = clamp(Math.round(y + q.dy * L), 0, H - 1), j = (sy * W + sx) * 4;
        const fx = clamp((x - a0) / (a1 - a0) * q.gw - 0.5, 0, q.gw - 1), fy = clamp((y - b0) / (b1 - b0) * q.gh - 0.5, 0, q.gh - 1), u0 = fx | 0, v0 = fy | 0, u1 = Math.min(q.gw - 1, u0 + 1), v1 = Math.min(q.gh - 1, v0 + 1), tu = fx - u0, tv = fy - v0;
        const o = ((y - Y0) * bw + x - X0) * 4; buf[o + 3] = al;
        for (let c = 0; c < 3; c++) { const g = q.g[c]; buf[o + c] = d[j + c] + (g[v0 * q.gw + u0] * (1 - tu) + g[v0 * q.gw + u1] * tu) * (1 - tv) + (g[v1 * q.gw + u0] * (1 - tu) + g[v1 * q.gw + u1] * tu) * tv; }
      }
      for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) { const o = ((y - Y0) * bw + x - X0) * 4, al = buf[o + 3]; if (!al) continue; const i = (y * W + x) * 4; for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * (1 - al) + buf[o + c] * al; }
    }
    return out;
  }

  /* ---------- 진단 ---------- */
  /* skip: 사람이 선 자리. 기댄 몸이나 팔의 선은 수평을 재는 데 쓰지 않는다 */
  function tilt(img, skip) {
    /* 가장자리 점마다 방향을 알고 있으니, 방향이 맞는 점끼리만 모아 긴 직선이 가장 많이 서는 각도를 찾는다 */
    const f = Math.max(1, Math.round(Math.max(img.w, img.h) / 420)), g = shrink(gray(img), img.w, img.h, f), w = g.w, h = g.h, G = boxBlur(g.d, w, h, 1);
    { const q = Float32Array.from(G).sort(), lo = q[(q.length * 0.02) | 0], k = 0.85 / Math.max(0.12, q[(q.length * 0.98) | 0] - lo); if (k > 1) for (let i = 0; i < G.length; i++) G[i] = (G[i] - lo) * k; }
    const P = [[], []], MAXA = 12, ST = 0.25, N = Math.round(MAXA * 2 / ST) + 1;
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x, gx = (G[i + 1] - G[i - 1]) * 2 + G[i + 1 - w] - G[i - 1 - w] + G[i + 1 + w] - G[i - 1 + w], gy = (G[i + w] - G[i - w]) * 2 + G[i + w - 1] - G[i - w - 1] + G[i + w + 1] - G[i - w + 1], m = Math.hypot(gx, gy) / 4; if (m < 0.02 || (skip && skip.some((b) => x > b[0] * w && x < b[2] * w && y > b[1] * h && y < b[3] * h))) continue;
      let a = Math.atan2(gy, gx) * 180 / Math.PI; if (a > 90) a -= 180; else if (a <= -90) a += 180;
      const dv = a, dh = a > 0 ? a - 90 : a + 90, wt = Math.min(m, 0.1) * 10;
      if (Math.abs(dh) < MAXA + 4) P[0].push([x - w / 2, y - h / 2, wt, dh]); else if (Math.abs(dv) < MAXA + 4) P[1].push([x - w / 2, y - h / 2, wt, dv]);
    }
    const R = Math.ceil(Math.hypot(w, h) / 2) + 2, curve = (pts, vert) => {
      /* 올려다본 건물은 양옆 기둥이 서로 반대로 눕는다. 그래서 세로줄은 가운데에 있는 것을 더 믿는다 */
      const sc = new Float64Array(N), need = (vert ? h : w) * 0.16;
      for (let t = 0; t < N; t++) {
        const deg = t * ST - MAXA, a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), H = new Float64Array(2 * R + 3);
        for (const p of pts) { const e = p[3] - deg; if (e > 4 || e < -4) continue; const q = (vert ? p[0] * c + p[1] * s : p[1] * c - p[0] * s) + R, z = q | 0, u = q - z, k = p[2] * Math.exp(-e * e / 5); H[z] += k * (1 - u); H[z + 1] += k * u; }
        let v = 0; for (let i = 1; i < H.length - 1; i++) if (H[i] >= H[i - 1] && H[i] > H[i + 1]) { const b = (H[i] + (H[i - 1] + H[i + 1]) / 2) - need; if (b > 0) v += Math.pow(b / need, 1.5) * (vert ? Math.pow(1 - 0.95 * Math.min(1, Math.abs(i - R) / (w / 2)), 1.6) * 1.5 : 1); }
        sc[t] = v;
      }
      return sc;
    };
    const A = curve(P[0], false), B = curve(P[1], true), C = A.map((v, i) => v + B[i] * 0.8), S = C.map((_, i) => { let s = 0, n = 0; for (let k = -3; k <= 3; k++) if (C[i + k] != null) { const q = 4 - Math.abs(k); s += C[i + k] * q; n += q; } return s / n; });
    const med = Float64Array.from(S).sort()[N >> 1]; let b = 0, tot = 0; for (let t = 0; t < N; t++) { S[t] = Math.max(0, S[t] - med * 1.15); tot += S[t]; if (S[t] > S[b]) b = t; }
    /* 봉우리 가까이에 점수가 얼마나 몰려 있는지가 확신의 크기 */
    let near = 0, mu = 0; for (let t = Math.max(0, b - 6); t <= Math.min(N - 1, b + 6); t++) { near += S[t]; mu += S[t] * t; }
    const angle = near ? mu / near * ST - MAXA : 0, conf = tot ? near / tot : 0, edge = b < 4 || b > N - 5;
    /* 가로줄이 하나도 없고 세로줄 각도가 넓게 퍼졌으면 기울기가 아니라 원근이다. 잘못 돌리느니 그대로 둔다 */
    let wide = 0; for (let t = 0; t < N; t++) if (S[t] > S[b] * 0.5) wide++;
    const lean = wide * ST > 4 && Math.max(...A) < 0.2;
    return { angle: lean || edge || conf < 0.45 || S[b] < 0.25 || (Math.abs(angle) > 7 && (conf < 0.8 || S[b] < 1)) ? 0 : angle, conf, peak: S[b], raw: angle };
  }
  function stats(img) {
    const d = img.data, n = img.w * img.h, H = new Uint32Array(256), C = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], w = img.w, hh = img.h;
    let ts = 0, tn = 0, cs = 0, cn = 0, clip = 0, dark = 0, bright = 0, sum = 0, chroma = 0, neon = 0, glow = 0, low = 0, wr = 0, wg = 0, wb = 0, wn = 0, ar = 0, ag = 0, ab = 0;
    for (let j = 0; j < n * 4; j += 4) {
      const r = d[j], g = d[j + 1], b = d[j + 2], l = luma(r, g, b), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      H[l | 0]++; sum += l; C[0][r]++; C[1][g]++; C[2][b]++; ar += r; ag += g; ab += b;
      const i = j >> 2, y = (i / w) | 0, x = i - y * w; if (y < hh * 0.35) { ts += l; tn++; } else if (x > w * 0.22 && x < w * 0.78) { cs += l; cn++; } if (mn >= 250) clip++; if (l < 62) dark++; if (l > 188) bright++;
      chroma += mx - mn; if (mx > 150 && (mx - mn) / mx > 0.86) neon++; if (r > 135 && r - b > 45 && r >= g) { if (y < hh * 0.5) glow++; else low++; }
      /* 회색에 가까웠을 법한 중간 밝기 점으로 색 치우침을 잰다 */
      if (l > 45 && l < 235 && mn < 250) { const s = (mx - mn) / mx, k = s < 0.45 ? (1 - s / 0.45) : 0; wr += r / l * k; wg += g / l * k; wb += b / l * k; wn += k; }
    }
    const pct = (q, A = H) => { let s = 0; for (let i = 0; i < 256; i++) { s += A[i]; if (s >= q * n) return i; } return 255; };
    /* 색 치우침은 두 가지로 본다: 회색에 가까운 점들, 그리고 가장 밝은 곳과 전체 평균이 함께 치우쳤는지 */
    const wl = C.map((c) => pct(0.97, c)), wa = (wl[0] + wl[1] + wl[2]) / 3, al = (ar + ag + ab) / 3, near = wn > n * 0.12 ? { rb: (wr - wb) / wn, gm: (wg - (wr + wb) / 2) / wn } : { rb: 0, gm: 0 };
    const both = (a, b) => (a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)) : 0), big = (a, b) => (Math.abs(a) > Math.abs(b) ? a : b);
    const cast = { rb: big(near.rb, both((wl[0] - wl[2]) / wa, (ar - ab) / al)), gm: big(near.gm, both((wl[1] - (wl[0] + wl[2]) / 2) / wa, (ag - (ar + ab) / 2) / al)) };
    return { n, mean: sum / n, clip: clip / n, dark: dark / n, bright: bright / n, chroma: chroma / n, neon: neon / n, glow: glow / (n * 0.5), low: low / (n * 0.5), p90: pct(0.9), peak: pct(0.998), p1: pct(0.01), p5: pct(0.05), p25: pct(0.25), p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), cast, top: ts / tn, mid: cs / cn };
  }
  function noise(img) {
    const { w, h } = img, L = gray(img), B = 12, v = [];
    for (let y = 1; y + B < h - 1; y += B) for (let x = 1; x + B < w - 1; x += B) {
      let s = 0, m = 0; for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) { const o = (y + j) * w + x + i; m += L[o]; s += Math.abs(L[o - w - 1] + L[o - w + 1] + L[o + w - 1] + L[o + w + 1] - 2 * (L[o - 1] + L[o + 1] + L[o - w] + L[o + w]) + 4 * L[o]); }
      m /= B * B; if (m > 0.03 && m < 0.97) v.push(s / (B * B) / 6 * 1.2533 * 255);
    }
    if (v.length < 20) return 0; v.sort((a, b) => a - b); return v[Math.floor(v.length * 0.25)];
  }
  function blurriness(img) {
    /* 이미 흐린 사진은 한 번 더 흐려도 변화가 작다 */
    const f = Math.max(1, Math.round(Math.max(img.w, img.h) / 1100)), g = shrink(gray(img), img.w, img.h, f), { w, h } = g, a = g.d, r = [0, 0];
    const run = (dx, dy) => {
      let sa = 0, sv = 0;
      for (let y = 5; y < h - 5; y++) for (let x = 5; x < w - 5; x++) {
        const i = y * w + x, st = dx ? 1 : w, d0 = Math.abs(a[i] - a[i - st]); if (d0 < 0.012) continue;
        let b1 = 0, b0 = 0; for (let k = -4; k <= 4; k++) { b1 += a[i + k * st]; b0 += a[i - st + k * st]; }
        const db = Math.abs(b1 - b0) / 9; sa += d0; sv += Math.max(0, d0 - db);
      }
      return sa ? 1 - sv / sa : 0;
    };
    r[0] = run(1, 0); r[1] = run(0, 1); return Math.max(r[0], r[1]);
  }

  /* ---------- 빛샘과 빛번짐 ----------
     렌즈나 필름에 새어 든 빛은 장면 위에 얇게 더해진 빛이다. 그 층을 작은 지도로 어림한 다음 빛의 세기(선형) 기준으로 뺀다.
     본래 밝은 하늘이나 노란 벽과 헷갈리지 않도록, 어두운 자리까지 함께 떠 있고 경계 없이 스르르 사라지는 빛만 고른다. */
  const LIN = new Float32Array(256); for (let i = 0; i < 256; i++) LIN[i] = Math.pow(i / 255, 2.2);
  const GAM = new Uint8ClampedArray(4097); for (let i = 0; i <= 4096; i++) GAM[i] = Math.pow(i / 4096, 1 / 2.2) * 255 + 0.5;
  function median(a) { if (!a.length) return 0; const b = Float32Array.from(a).sort(); return b[b.length >> 1]; }
  const quant = (a, q) => { if (!a.length) return 0; const b = Float32Array.from(a).sort(); return b[Math.min(b.length - 1, Math.floor(q * b.length))]; };
  function rank(src, w, h, r, q) {
    const out = new Float32Array(w * h), buf = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { buf.length = 0; for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) buf.push(src[j * w + i]); buf.sort((a, b) => a - b); out[y * w + x] = buf[Math.floor(q * (buf.length - 1))]; }
    return out;
  }
  const soft = (a, w, h, r, n) => { for (let i = 0; i < (n || 3); i++) a = boxBlur(a, w, h, r); return a; };
  function lowres(img, edge) {
    const k = Math.min(1, edge / Math.max(img.w, img.h)), w = Math.max(8, Math.round(img.w * k)), h = Math.max(8, Math.round(img.h * k)), N = w * h, c = [new Float32Array(N), new Float32Array(N), new Float32Array(N)], n = new Float32Array(N), d = img.data;
    for (let y = 0, j = 0; y < img.h; y++) { const v = Math.min(h - 1, (y * h / img.h) | 0) * w; for (let x = 0; x < img.w; x++, j += 4) { const i = v + Math.min(w - 1, (x * w / img.w) | 0); c[0][i] += LIN[d[j]]; c[1][i] += LIN[d[j + 1]]; c[2][i] += LIN[d[j + 2]]; n[i]++; } }
    for (let i = 0; i < N; i++) for (let k2 = 0; k2 < 3; k2++) c[k2][i] /= Math.max(1, n[i]); return { w, h, c };
  }
  function half(s) {
    const w = s.w >> 1, h = s.h >> 1, N = w * h, mk = () => [new Float32Array(N), new Float32Array(N), new Float32Array(N)], mean = mk(), min = mk();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) { const a = s.c[k], z = s.min ? s.min[k] : a, o = y * 2 * s.w + x * 2, p = a[o], q = a[o + 1], r = a[o + s.w], t = a[o + s.w + 1]; mean[k][y * w + x] = (p + q + r + t) / 4; min[k][y * w + x] = Math.min(z[o], z[o + 1], z[o + s.w], z[o + s.w + 1]); } return { w, h, mean, min, c: mean };
  }
  /* 가장자리에서 새어 든 붉거나 노란 빛 */
  function findLeak(fine, S, sunset) {
    const { w, h, mean } = S, N = w * h, [r, g, b] = mean, L = Math.max(w, h); let best = null;
    for (const [axis, q] of [["warm", (i) => r[i] - b[i]], ["pink", (i) => r[i] - g[i]]]) {
      const Q = new Float32Array(N); for (let i = 0; i < N; i++) Q[i] = q(i);
      const M = rank(Q, w, h, 3, 0.5), F = rank(Q, w, h, 4, 0.08), Ms = soft(M, w, h, 2, 2), b0 = Math.max(0, quant(Ms, 0.35)); let pk = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const e = Math.min(x, y, w - 1 - x, h - 1 - y); if (e > L * 0.06) continue; const i = y * w + x; if (Ms[i] > Ms[pk] || !(pk || i)) pk = i; }
      let top = 0; for (let i = 0; i < N; i++) if (Ms[i] > top) top = Ms[i];
      const A = Ms[pk] - b0; if (A < 0.05 || Ms[pk] < top * 0.8) continue;
      /* 봉우리에서 이어진 자리만 */
      const reg = new Uint8Array(N), st = [pk]; reg[pk] = 1; let area = 0, topRow = 0; while (st.length) { const i = st.pop(), x = i % w, y = (i / w) | 0; area++; if (y === 0) topRow++; for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = x + u, c = y + v, j = c * w + a; if (a < 0 || c < 0 || a >= w || c >= h || reg[j] || Ms[j] - b0 < A * 0.3) continue; reg[j] = 1; st.push(j); } }
      const fl = []; for (let i = 0; i < N; i++) if (reg[i] && Ms[i] - b0 > A * 0.6) fl.push((F[i] - b0) / (Ms[i] - b0)); const floor = median(fl);
      /* 봉우리에서 바깥으로 나가며 얼마나 갑자기 끊기는지 본다. 벽이나 옷은 뚝 끊기고 새어 든 빛은 스르르 사라진다 */
      const px = pk % w, py = (pk / w) | 0, sp = Math.max(2, Math.round(L * 0.035)), jumps = [];
      for (let s = 0; s < 24; s++) {
        const t = s / 24 * 6.2832, prof = []; for (let d = 0; d < L * 0.9; d++) { let v = 0, n = 0; for (let e = -2; e <= 2; e++) { const a = t + e * 0.045, x = Math.round(px + Math.cos(a) * d), y = Math.round(py + Math.sin(a) * d); if (x < 0 || y < 0 || x >= w || y >= h) continue; v += Q[y * w + x]; n++; } if (!n) break; prof.push(v / n); }
        if (prof.length < L * 0.18) continue; let lo = 1e9; for (const v of prof) lo = Math.min(lo, v); const drop = prof[0] - Math.max(lo, b0); if (drop < A * 0.6) continue; let mj = 0; for (let d = 0; d + sp < prof.length; d++) mj = Math.max(mj, prof[d] - prof[d + sp]); jumps.push(mj / drop);
      }
      const jump = jumps.length > 2 ? median(jumps) : 1, cover = area / N, sky = sunset || topRow > w * 0.62;
      const o = { axis, A, floor, jump, cover, pk, ok: A > 0.07 && floor > 0.42 && jump < 0.5 && cover > 0.03 && cover < 0.6 && !sky, Ms, b0, reg };
      if (!best || (o.ok && !best.ok) || (o.ok === best.ok && o.A > best.A)) best = o;
    }
    return best;
  }
  function leakMap(S, o) {
    const { w, h, mean, min } = S, N = w * h, t = new Float32Array(N), sel = [], out = []; for (let i = 0; i < N; i++) t[i] = Math.max(0, o.Ms[i] - o.b0);
    /* 새어 든 빛의 색은 그 자리에서 가장 어두운 점들이 띤 색이다 */
    const lum = (i) => luma(min[0][i], min[1][i], min[2][i]); for (let i = 0; i < N; i++) if (o.reg[i] && t[i] > o.A * 0.45) sel.push(i); sel.sort((a, b) => lum(a) / t[a] - lum(b) / t[b]); const dk = sel.slice(0, Math.max(6, sel.length * 0.15 | 0));
    const c = [0, 1, 2].map((k) => median(dk.map((i) => mean[k][i] / t[i]))), D = o.axis === "warm" ? c[0] - c[2] : c[0] - c[1], z = D > 0.2 ? 1 / D : 1, k0 = Math.min(c[0] * z, 2.2), col = [k0, Math.min(c[1] * z, k0 * 0.8), Math.min(c[2] * z, k0 * 0.8)];
    let m = new Float32Array(N); for (let i = 0; i < N; i++) m[i] = o.reg[i] ? 1 : 0; m = soft(m, w, h, 3, 2);
    const T = soft(t.map((v, i) => v * Math.min(1, m[i] * 1.5)), w, h, 1, 2); for (let k = 0; k < 3; k++) { const fl = soft(rank(min[k], w, h, 2, 0.1), w, h, 3, 3), a = new Float32Array(N); for (let i = 0; i < N; i++) a[i] = Math.min(T[i] * col[k], fl[i] * 0.96); out.push(soft(a, w, h, 1, 2)); }
    /* 빛이 새지 않은 둘레의 색을 견줘, 걷어 낸 자리가 그보다 훨씬 어둡거나 엉뚱한 색이 되지 않게 붙든다 */
    const wt = new Float32Array(N); for (let i = 0; i < N; i++) wt[i] = Math.max(1e-6, (1 - Math.min(1, m[i] * 1.6)) ** 2); const R0 = Math.max(w, h) * 0.12, wa = soft(wt, w, h, R0, 3), keep = new Float32Array(N).fill(1), sm = mean.map((q) => soft(q, w, h, 2, 2));
    const ref = mean.map((q) => { const a = soft(q.map((v, i) => v * wt[i]), w, h, R0, 3); return a.map((v, i) => v / wa[i]); });
    for (let i = 0; i < N; i++) { const F = luma(sm[0][i], sm[1][i], sm[2][i]), V = luma(out[0][i], out[1][i], out[2][i]), fl = luma(ref[0][i], ref[1][i], ref[2][i]) * 0.6; if (V > 1e-5) keep[i] = clamp((F - fl) / V, 0.25, 1); }
    const ks = soft(keep, w, h, 2, 2); for (const a of out) for (let i = 0; i < N; i++) a[i] *= ks[i];
    return out;
  }
  /* 해나 창이 렌즈에 바로 들어 한쪽이 허옇게 뜬 빛. 어두운 점은 떴는데 밝은 점과의 차이는 줄어든 곳을 찾는다 */
  function findVeil(S) {
    const { w, h, mean, min } = S, N = w * h, L = Math.max(w, h), Y = new Float32Array(N), Z = new Float32Array(N); for (let i = 0; i < N; i++) { Y[i] = luma(mean[0][i], mean[1][i], mean[2][i]); Z[i] = luma(min[0][i], min[1][i], min[2][i]); }
    const F = rank(Z, w, h, 5, 0.02), H = rank(Y, w, h, 5, 0.97), use = []; for (let i = 0; i < N; i++) if (H[i] - F[i] > 0.1) use.push(i); if (use.length < N * 0.2) return null; /* 밝고 어두운 것이 함께 있는 자리에는 거의 언제나 검은 점이 있다. 그 점이 한쪽에서만 떠 있으면 새어 든 빛이다 */
    const blob = []; { let x = 0, y = 0, n = 0; for (let i = 0; i < N; i++) if (Z[i] > 0.9) { x += i % w; y += (i / w) | 0; n++; } if (n > 2 && n < N * 0.12) blob.push([x / n, y / n]); }
    const src = blob.slice(); for (let k = 0; k < 8; k++) { const t = k / 7; src.push([t * w, -L * 0.04], [t * w, h + L * 0.04], [-L * 0.04, t * h], [w + L * 0.04, t * h]); } let best = null;
    for (const [sx, sy] of src) for (const R of [0.22, 0.34, 0.5]) {
      const G = (i) => { const d = Math.hypot(i % w - sx, ((i / w) | 0) - sy) / (L * R); return 1 / (1 + d * d) ** 1.5; }; let sg = 0, sf = 0, gg = 0, gf = 0, ff = 0, n = 0; const near = [], far = [], nr = [], fr = [];
      for (const i of use) { const g = G(i), f = F[i]; sg += g; sf += f; gg += g * g; gf += g * f; ff += f * f; n++; if (g > 0.4) { near.push(f / H[i]); nr.push(f); } else if (g < 0.16) { far.push(f / H[i]); fr.push(f); } }
      if (near.length < N * 0.02 || far.length < N * 0.08) continue; const vg = gg / n - (sg / n) ** 2, vf = ff / n - (sf / n) ** 2, cv = gf / n - sg * sf / n / n, r2 = cv > 0 ? cv * cv / (vg * vf) : 0, rise = quant(nr, 0.2), lift = quant(fr, 0.75);
      const o = { r2, rise, lift, R, sx, sy, near: near.length / N, score: r2 * Math.min(1, rise / 0.06) * (lift < 0.03 ? 1 : 0.03 / lift) }; if (!best || o.score > best.score) best = Object.assign(o, { G });
    }
    if (!best) return null; best.ok = best.near > 0.08 && best.r2 > 0.38 && best.rise > 0.05 && best.rise < 0.4 && best.lift < 0.065 && best.rise > best.lift * 2.5; best.F = F; best.use = use; return best;
  }
  function veilMap(S, o) {
    const { w, h, min } = S, N = w * h, out = [], amp = [], fls = []; for (let k = 0; k < 3; k++) {
      const F = rank(min[k], w, h, 3, 0.04), q = [], far = []; for (const i of o.use) { const g = o.G(i); if (g < 0.16) far.push(F[i]); } const z = quant(far, 0.5);
      for (const i of o.use) { const g = o.G(i); if (g > 0.25) q.push(Math.max(0, F[i] - z) / g); } amp.push(quant(q, 0.35)); fls.push(soft(F, w, h, 3, 2));
    }
    /* 해에서 번진 빛은 거의 흰빛이라, 색마다 다르게 빼서 다른 색이 돌지 않게 묶는다 */
    const av = (amp[0] + amp[1] + amp[2]) / 3; for (let k = 0; k < 3; k++) { const a = clamp(amp[k], av * 0.88, av * 1.12), m = new Float32Array(N); for (let i = 0; i < N; i++) m[i] = Math.min(a * o.G(i), Math.max(fls[0][i], fls[1][i], fls[2][i]) * 0.96); out.push(soft(m, w, h, 1, 2)); } return out;
  }
  /* 밤에 가로등이나 간판 둘레로 번진 빛. 불빛 둘레를 고리로 나눠 가장 어두운 쪽 점들이 얼마나 떠 있는지 잰다 */
  function findHalo(fine) {
    const { w, h, c } = fine, N = w * h, L = Math.max(w, h), Y = new Float32Array(N); let wide = 0; for (let i = 0; i < N; i++) { Y[i] = luma(c[0][i], c[1][i], c[2][i]); if (Y[i] > 0.2) wide++; } if (quant(Y, 0.5) > 0.06 || wide > N * 0.09) return null;
    const lab = new Int32Array(N), srcs = []; let id = 0; const hot = (i) => Math.max(c[0][i], c[1][i], c[2][i]) > 0.68 && Y[i] > 0.42;
    for (let s = 0; s < N; s++) { if (lab[s] || !hot(s)) continue; id++; const st = [s]; let x0 = 0, y0 = 0, n = 0; lab[s] = id; while (st.length) { const i = st.pop(), x = i % w; x0 += x; y0 += (i / w) | 0; n++; for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < N && !lab[j] && hot(j)) { lab[j] = id; st.push(j); } } if (n < N * 0.012) srcs.push({ x: x0 / n, y: y0 / n, r: Math.sqrt(n / Math.PI), n }); }
    srcs.sort((a, b) => b.n - a.n); const list = [], bg = [0, 1, 2].map((k) => quant(c[k], 0.4)), RM = Math.round(L * 0.16);
    for (const s of srcs.slice(0, 24)) {
      const bins = []; for (let y = Math.max(0, Math.floor(s.y - RM)); y <= Math.min(h - 1, s.y + RM); y++) for (let x = Math.max(0, Math.floor(s.x - RM)); x <= Math.min(w - 1, s.x + RM); x++) { const d = Math.hypot(x - s.x, y - s.y) - s.r, b = Math.max(0, Math.floor(d)); if (d < 0 || b >= RM) continue; (bins[b] || (bins[b] = [])).push(y * w + x); }
      const prof = [0, 1, 2].map((k) => { const v = []; for (let b = 0; b < RM; b++) v.push(bins[b] && bins[b].length > 3 ? quant(bins[b].map((i) => c[k][i]), 0.3) : b ? v[b - 1] : 0); const base = Math.max(bg[k], quant(v.slice(RM >> 1), 0.3)); for (let b = 1; b < RM; b++) v[b] = Math.min(v[b], v[b - 1]); return v.map((q, b) => Math.max(0, q - base) * Math.min(1, (RM - b) / (RM * 0.4))); });
      const at = Math.round(2 + L * 0.012), e = luma(prof[0][at], prof[1][at], prof[2][at]); if (e > 0.02) list.push({ s, prof, e });
    }
    return { ok: list.length > 0, list, n: srcs.length, lev: list.length ? Math.max(...list.map((q) => q.e)) : 0 };
  }
  function haloMap(fine, S, o) {
    const { w, h } = fine, out = [0, 1, 2].map(() => new Float32Array(w * h)); for (const { s, prof } of o.list) { const RM = prof[0].length; for (let y = Math.max(0, Math.floor(s.y - RM)); y < Math.min(h, s.y + RM); y++) for (let x = Math.max(0, Math.floor(s.x - RM)); x < Math.min(w, s.x + RM); x++) { const d = Math.max(0, Math.hypot(x - s.x, y - s.y) - s.r), b = d | 0; if (b >= RM - 1) continue; for (let k = 0; k < 3; k++) { const v = prof[k][b] + (prof[k][b + 1] - prof[k][b]) * (d - b), i = y * w + x; if (v > out[k][i]) out[k][i] = v; } } } return out;
  }
  /* 스스로 고칠 만큼 뚜렷한 빛(found)과, 확실하지 않아 손으로만 걷게 두는 빛을 나눈다 */
  function light(img, hint) {
    const big = lowres(img, 480), fine = half(big), S = half(fine), h = hint || {}, out = { found: [] }, dbg = {};
    const lk = dbg.leak = h.gray ? null : findLeak(fine, S, h.sunset), v = dbg.veil = lk && lk.ok ? null : findVeil(S), ha = dbg.halo = findHalo(fine);
    if (lk && (lk.ok || (!(v && v.ok) && lk.floor > 0.45 && lk.jump < 0.85 && lk.cover < 0.6 && !h.sunset))) { out.leak = { w: S.w, h: S.h, m: leakMap(S, lk), flip: lk.axis === "pink" ? 1 : 0.75 }; if (lk.ok) out.found.push("leak"); }
    else if (v && !h.sunset && !h.night) { out.leak = { w: S.w, h: S.h, m: veilMap(S, v) }; if (v.ok) out.found.push("veil"); }
    if (ha && ha.ok) { out.halo = { w: fine.w, h: fine.h, m: haloMap(fine, S, ha) }; out.found.push("halo"); }
    Object.defineProperty(out, "dbg", { value: dbg, enumerable: false }); return out;
  }
  function unlight(img, light, p) {
    const maps = []; if (light && light.leak && p.leak > 0) maps.push([light.leak, p.leak / 100]); if (light && light.halo && p.halo > 0) maps.push([light.halo, p.halo / 100 * 0.8]); if (!maps.length) return img; const flip = light.leak && light.leak.flip || 0.6;
    const { w, h, data: d } = img, out = new Uint8ClampedArray(w * h * 4), V = new Float32Array(3), J = new Float32Array(3);
    for (let y = 0, j = 0; y < h; y++) {
      const rows = maps.map(([m, k]) => { const f = clamp((y + 0.5) / h * m.h - 0.5, 0, m.h - 1), a = f | 0; return { m, k, a: a * m.w, b: Math.min(m.h - 1, a + 1) * m.w, t: f - a }; });
      for (let x = 0; x < w; x++, j += 4) {
        V[0] = V[1] = V[2] = 0; for (const R of rows) { const M = R.m, f = clamp((x + 0.5) / w * M.w - 0.5, 0, M.w - 1), a = f | 0, b = Math.min(M.w - 1, a + 1), t = f - a, w0 = (1 - t) * (1 - R.t), w1 = t * (1 - R.t), w2 = (1 - t) * R.t, w3 = t * R.t; for (let c = 0; c < 3; c++) { const q = M.m[c]; V[c] += (q[R.a + a] * w0 + q[R.a + b] * w1 + q[R.b + a] * w2 + q[R.b + b] * w3) * R.k; } }
        const mx = Math.max(V[0], V[1], V[2]); if (mx < 0.0006) { out[j] = d[j]; out[j + 1] = d[j + 1]; out[j + 2] = d[j + 2]; out[j + 3] = 255; continue; }
        /* 하얗게 넘친 곳으로 갈수록 덜 빼서 경계가 생기지 않게 한다 */
        const hi = LIN[Math.min(d[j], d[j + 1], d[j + 2])], e = clamp((hi - 0.45) / 0.55, 0, 1), keep = 1 - 0.85 * e * e * (3 - 2 * e);
        for (let c = 0; c < 3; c++) { const v = LIN[d[j + c]], o = v - V[c] * keep, fl = v * 0.08; /* 바닥에 닿기 전에 부드럽게 눕힌다 */ J[c] = o > fl * 2 ? o : fl + fl * Math.exp((o - fl * 2) / Math.max(1e-5, fl)); }
        /* 넘쳐서 잘린 색은 남은 두 색에 맞춰 초록이나 하늘빛으로 돌아가지 않게 한다 */
        if (d[j] > d[j + 1] && J[0] < J[1] * flip) J[0] = J[1] * flip; if (d[j] > 246 && J[0] < J[1]) J[0] = J[1]; for (let c = 0; c < 3; c++) out[j + c] = GAM[(clamp(J[c], 0, 1) * 4096) | 0]; out[j + 3] = 255;
      }
    }
    return { w, h, data: out };
  }

  /* ---------- 얼굴 다듬기 ----------
     얼굴과 이목구비의 모양, 표정, 타고난 피부색은 바꾸지 않는다. 그 얼굴이 본래 띤 색을 기준으로 얼룩, 번들거림, 그늘만 고르게 한다. */
  const pt = (P, a, b) => { let x = 0, y = 0; for (let i = a; i <= b; i++) { x += P[i][0]; y += P[i][1]; } const n = b - a + 1; return [x / n, y / n]; };
  function fillPoly(m, w, h, Q, v) {
    let y0 = 1e9, y1 = -1e9; for (const q of Q) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(h - 1, y1); y++) { const xs = [], c = y + 0.5; for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; if ((a[1] <= c) !== (b[1] <= c)) xs.push(a[0] + (c - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); } xs.sort((a, b) => a - b); for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.round(xs[i])); x < Math.min(w, Math.round(xs[i + 1])); x++) m[y * w + x] = v; }
  }
  const swell = (Q, k, add) => { let x = 0, y = 0; for (const q of Q) { x += q[0]; y += q[1]; } x /= Q.length; y /= Q.length; return Q.map((q) => { const d = Math.hypot(q[0] - x, q[1] - y) || 1, z = k + add / d; return [x + (q[0] - x) * z, y + (q[1] - y) * z]; }); };
  /* 잡티 찾기. 짧은 선을 여러 방향으로 대어 보면 둥근 점은 어느 쪽으로든 메워지고, 주름이나 머리카락, 안경테 같은 선은 제 방향에서 그대로 남는다 */
  const RAYS = [[1, 0], [0.924, 0.383], [0.707, 0.707], [0.383, 0.924], [0, 1], [-0.383, 0.924], [-0.707, 0.707], [-0.924, 0.383]];
  function fillDots(a, w, h, len) {
    const n = w * h, r = Math.max(1, Math.round(len / 2)), lo = new Float32Array(n).fill(1e9), av = new Float32Array(n), t = new Float32Array(n), u = new Float32Array(n);
    const pass = (s, o, off, big) => { for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) { let v = s[i]; for (let q = 0; q < off.length; q += 2) { const X = x + off[q], Z = y + off[q + 1]; if (X < 0 || Z < 0 || X >= w || Z >= h) continue; const c = s[Z * w + X]; if (big ? c > v : c < v) v = c; } o[i] = v; } };
    for (const [dx, dy] of RAYS) { const off = [], seen = {}; for (let q = -r; q <= r; q++) { const X = Math.round(dx * q), Z = Math.round(dy * q), key = X + "," + Z; if (q && !seen[key]) { seen[key] = 1; off.push(X, Z); } } pass(a, t, off, true); pass(t, u, off, false); for (let i = 0; i < n; i++) { if (u[i] < lo[i]) lo[i] = u[i]; av[i] += u[i] / RAYS.length; } }
    return { lo, av };
  }
  function grow(a, sw, sh, w, h, f) {
    if (f === 1) return a; const o = new Float32Array(w * h); for (let y = 0, i = 0; y < h; y++) { const fy = clamp((y + 0.5) / f - 0.5, 0, sh - 1), y0 = fy | 0, y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0; for (let x = 0; x < w; x++, i++) { const fx = clamp((x + 0.5) / f - 0.5, 0, sw - 1), x0 = fx | 0, x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0; o[i] = (a[y0 * sw + x0] * (1 - tx) + a[y0 * sw + x1] * tx) * (1 - ty) + (a[y1 * sw + x0] * (1 - tx) + a[y1 * sw + x1] * tx) * ty; } } return o;
  }
  function dots(Y, R, B, like, w, h, W) {
    const f = Math.max(1, Math.round(W / 200)), s = (a) => { const q = shrink(a, w, h, f); return q; }, y = s(Y), sw = y.w, sh = y.h, n = sw * sh, V = W / f, rr = s(R).d, bb = s(B).d, lk = s(like).d, a = V > 90 ? soft(y.d, sw, sh, 1, 1) : y.d, neg = new Float32Array(n), red = new Float32Array(n), L = Math.max(3, V * 0.105);
    for (let i = 0; i < n; i++) { neg[i] = -a[i]; red[i] = -(rr[i] - bb[i] * 0.35) / Math.max(0.06, a[i]); }
    const D = fillDots(a, sw, sh, L), H = fillDots(neg, sw, sh, L * 0.7), Q = fillDots(red, sw, sh, L), K = fillDots(lk, sw, sh, L), dark = new Float32Array(n), lite = new Float32Array(n), rd = new Float32Array(n), line = new Float32Array(n), hair = new Float32Array(n);
    for (let i = 0; i < n; i++) { dark[i] = D.lo[i] - a[i]; lite[i] = H.lo[i] + a[i]; rd[i] = Q.lo[i] - red[i]; line[i] = clamp(((D.av[i] - D.lo[i]) / Math.max(0.05, D.av[i]) - 0.035) / 0.12, 0, 1); hair[i] = clamp(((D.av[i] - D.lo[i] + H.av[i] - H.lo[i]) / Math.max(0.05, D.av[i]) - 0.03) / 0.14, 0, 1); }
    /* 크고 또렷하게 짙은 점은 그 사람의 특징이라 남긴다 */
    const seen = new Uint8Array(n); for (let i0 = 0; i0 < n; i0++) { if (seen[i0] || dark[i0] < 0.42 * D.lo[i0] || D.lo[i0] < 0.05) continue; const st = [i0], cell = []; seen[i0] = 1; while (st.length) { const i = st.pop(), x = i % sw; cell.push(i); for (const j of [x ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, i - sw, i + sw]) if (j >= 0 && j < n && !seen[j] && dark[j] > 0.3 * D.lo[j]) { seen[j] = 1; st.push(j); } } if (Math.sqrt(cell.length / Math.PI) < V * 0.0085) continue; for (const i of cell) for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) { const j = i + v * sw + u; if (j >= 0 && j < n) { dark[j] = -Math.abs(dark[j]); } } }
    /* 코 장신구처럼 유난히 반짝이는 점도 남긴다 */
    for (let i = 0; i < n; i++) if (lite[i] > 0.22 && lite[i] > a[i] * 0.3 && rr[i] / a[i] < 0.2) for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const j = i + v * sw + u; if (j >= 0 && j < n) { if (dark[j] >= 0) dark[j] = -1e-6; lite[j] = 0; } }
    const mole = new Float32Array(n); for (let i = 0; i < n; i++) if (dark[i] < 0) { mole[i] = 1; dark[i] = 0; rd[i] = 0; }
    const up = (z, q) => grow(q ? soft(z, sw, sh, 1, q) : z, sw, sh, w, h, f); return { dark: up(dark, 1), lite: up(lite, 1), red: up(rd, 1), line: up(line, 1), hair: up(soft(hair, sw, sh, Math.max(1, V * 0.03), 2), 0), like: up(K.lo, 1), mole: up(mole, 1) };
  }
  function retouch(img, faces, k, mean, src) { for (const P of faces) try { oneFace(img, P, k, mean, src); } catch (e) { /* 이 얼굴은 건너뛴다 */ } }
  function oneFace(img, P0, k, mean, src) {
    const W0 = Math.hypot(P0[16][0] - P0[0][0], P0[16][1] - P0[0][1]), LE = Math.max(img.w, img.h); if (!(W0 > 7)) return;
    const eye = pt(P0, 36, 47), chin = P0[8], ux = eye[0] - chin[0], uy = eye[1] - chin[1], fh = Math.hypot(ux, uy), up = [ux / fh, uy / fh];
    const brow = []; for (let i = 26; i >= 17; i--) { const c = 1 - Math.pow(Math.abs(i - 21.5) / 5, 2) * 0.55; brow.push([P0[i][0] + ux * 0.52 * c, P0[i][1] + uy * 0.52 * c]); } const hull0 = []; for (let i = 0; i <= 16; i++) hull0.push(P0[i]); hull0.push(...brow);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const q of hull0) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); } const pad = W0 * 0.3; x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad)); x1 = Math.min(img.w, Math.ceil(x1 + pad)); y1 = Math.min(img.h, Math.ceil(y1 + pad));
    const w = x1 - x0, h = y1 - y0, n = w * h; if (w < 8 || h < 8) return; const P = P0.map((q) => [q[0] - x0, q[1] - y0]), hull = hull0.map((q) => [q[0] - x0, q[1] - y0]), sub = (a, b) => P.slice(a, b + 1), W = W0;
    const Y = new Float32Array(n), R = new Float32Array(n), B = new Float32Array(n), d = img.data; for (let y = 0, i = 0; y < h; y++) for (let x = 0, j = ((y + y0) * img.w + x0) * 4; x < w; x++, i++, j += 4) { const l = luma(d[j], d[j + 1], d[j + 2]) / 255; Y[i] = l; R[i] = d[j] / 255 - l; B[i] = d[j + 2] / 255 - l; }
    /* 볼과 코에서 그 사람의 피부색을 잰다 */
    const core = new Float32Array(n), mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], disk = (c, r) => { for (let y = Math.max(0, Math.floor(c[1] - r)); y <= Math.min(h - 1, c[1] + r); y++) for (let x = Math.max(0, Math.floor(c[0] - r)); x <= Math.min(w - 1, c[0] + r); x++) if (Math.hypot(x - c[0], y - c[1]) <= r) core[y * w + x] = 1; };
    const rr = Math.max(1.5, W * 0.085); disk(mid(P[2], P[31], 0.55), rr); disk(mid(P[14], P[35], 0.55), rr); disk(P[29], rr * 0.7); disk(mid(P[27], [P[27][0] + ux, P[27][1] + uy], 0.28), rr * 0.8);
    const cy = [], ca = [], cb = []; for (let i = 0; i < n; i++) if (core[i] && Y[i] > 0.02) { cy.push(Y[i]); ca.push(R[i] / Y[i]); cb.push(B[i] / Y[i]); } if (cy.length < 8) return; const y0m = median(cy), a0 = median(ca), b0 = median(cb);
    /* 살빛은 밝기와 상관없이 빨강이 파랑보다 많다. 그렇지 않으면 조각이나 그림일 수 있으니 손대지 않는다 */
    if (a0 - b0 < 0.03 || y0m < 0.03) return;
    const mask = new Float32Array(n), wide = new Float32Array(n); fillPoly(mask, w, h, hull, 1); fillPoly(wide, w, h, swell(hull, 1.03, 0), 1);
    const pads = [[sub(36, 41), 1.25, 0.022], [sub(42, 47), 1.25, 0.022], [sub(48, 59), 1.08, 0.015]]; for (const [Q, a, b] of pads) fillPoly(mask, w, h, swell(Q, a, W * b), 0);
    for (const [a, b] of [[17, 21], [22, 26]]) { const Q = sub(a, b), t = W * 0.035; fillPoly(mask, w, h, Q.map((q) => [q[0] + up[0] * t, q[1] + up[1] * t]).concat(Q.slice().reverse().map((q) => [q[0] - up[0] * t, q[1] - up[1] * t])), 0); }
    fillPoly(mask, w, h, swell(sub(31, 35), 1, W * 0.012), 0);
    const M0 = soft(mask, w, h, W * 0.018, 2), A = soft(wide, w, h, W * 0.1, 3), M = new Float32Array(n), like = new Float32Array(n);
    for (let i = 0; i < n; i++) { const y = Math.max(0.02, Y[i]), da = R[i] / y - a0, db = B[i] / y - b0, dy = Y[i] / y0m, dark = clamp((dy - 0.28) / 0.25, 0, 1); like[i] = Math.exp(-(da * da / 0.055 + db * db / 0.085)) * dark; }
    /* 잡티를 먼저 지운다. 살빛과 다르다고 빠지지 않게, 둥근 점만큼은 둘레의 살로 본다 */
    const bm = pt(P, 17, 26), HA = 0.22, HB = 0.2, S = dots(Y, R, B, like, w, h, W), lk = soft(S.like, w, h, W * 0.012, 2); for (let i = 0; i < n; i++) { const x = i % w, z = (i / w) | 0, hi = clamp((((x - bm[0]) * up[0] + (z - bm[1]) * up[1]) / W - 0.02) / 0.08, 0, 1) /* 이마 위로 내려온 앞머리는 살로 보지 않는다 */; M[i] = Math.min(1, M0[i]) * Math.min(1, lk[i] * 1.35) * (1 - hi * clamp((S.hair[i] - HA) / HB, 0, 1)); }
    const Y0 = Y.slice(), sp = Math.min(1, k * 1.15) * clamp((W0 - 14) / 26, 0, 1); for (let i = 0; i < n; i++) { const m = M[i] * sp; if (m < 0.003) continue; const y = Y[i], ny = y + S.dark[i] * m * 0.96 - Math.min(S.lite[i], y * 0.4) * m * 0.55, z = ny / Math.max(0.02, y); Y[i] = ny; R[i] = R[i] * z - S.red[i] * ny * m * 0.96 * 0.9; B[i] = B[i] * z + S.red[i] * ny * m * 0.25; }
    const fr = W / LE, near = clamp((fr - 0.012) / 0.034, 0, 1), sm = k * near; /* 작게 찍힌 얼굴은 본래 결이 안 보이므로 덜 만진다 */
    /* 결: 모공 같은 잔결과 얼굴 윤곽은 남기고 그 사이의 얼룩만 줄인다 */
    const on = []; for (let i = 0; i < n; i += 3) if (M[i] > 0.5) on.push(Y[i]); if (on.length < 5) return; const span = clamp((quant(on, 0.92) - quant(on, 0.1)) / 0.36, 0.42, 1.1); /* 옅은 얼굴일수록 약하게 눌러 이목구비의 입체감을 지킨다 */
    const f = Math.max(1, Math.round(W / 220)), fine = boxBlur(boxBlur(Y, w, h, Math.max(1, W * 0.006)), w, h, Math.max(1, W * 0.006)), base = guided(Y, Y, w, h, Math.max(2, W * 0.05), (0.0028 + 0.0036 * k) * span * span, f), big = guided(Y, Y, w, h, Math.max(3, W * 0.2), 0.02, Math.max(1, f * 2)), Rs = soft(R.map((v, i) => v * M[i]), w, h, W * 0.05, 2), Bs = soft(B.map((v, i) => v * M[i]), w, h, W * 0.05, 2), Ms = soft(M, w, h, W * 0.05, 2);
    /* 빛: 알아보기 힘들 만큼 어두운 얼굴만 끌어올린다. 타고난 피부색이 짙은 얼굴을 하얗게 만들지 않는다 */
    const all = []; for (let i = 0; i < n; i++) if (M[i] > 0.4) all.push(Y[i]); if (all.length < 12) return; const med = quant(all, 0.55), floor = mean > 0.42 && med < mean * 0.5 ? 0.31 : 0.24, lift = med < floor ? Math.min(1.45, Math.pow(floor / med, 0.8)) : 1, g = 1 + (lift - 1) * Math.min(1, k * 1.5);
    /* 살빛의 색조는 누구나 주황 언저리에 있다. 카메라나 조명 탓에 분홍으로 쏠린 만큼만 돌려놓는다 */
    const gr = 1 - (0.2126 * a0 + 0.0722 * b0) / 0.7152 - 1, hue = (gr - b0) / Math.max(0.02, a0 - b0), pk = clamp(0.3 - hue, 0, 0.3) * (a0 - b0) * Math.min(1, k) * 0.45, deep = clamp((a0 - 0.42) / Math.max(0.05, a0), 0, 0.35) * Math.min(1, k * 1.2);
    const ye = clamp(hue - 0.6, 0, 0.5) * (a0 - b0) * Math.min(1, k) * 0.62 * 0.8, pale = clamp(0.32 - (a0 - b0), 0, 0.3) * 0.5 * Math.min(1, k * 1.2);
    /* 눈 밑 그늘 */
    const bag = new Float32Array(n); for (const [a, b] of [[36, 39], [42, 45]]) { const e0 = P[a], e1 = P[b], ew = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]), c = [(e0[0] + e1[0]) / 2 - up[0] * ew * 0.42, (e0[1] + e1[1]) / 2 - up[1] * ew * 0.42], ax = (e1[0] - e0[0]) / ew, ay = (e1[1] - e0[1]) / ew; for (let y = Math.max(0, Math.floor(c[1] - ew)); y < Math.min(h, c[1] + ew); y++) for (let x = Math.max(0, Math.floor(c[0] - ew)); x < Math.min(w, c[0] + ew); x++) { const s = ((x - c[0]) * ax + (y - c[1]) * ay) / (ew * 0.62), t = (-(x - c[0]) * ay + (y - c[1]) * ax) / (ew * 0.3), q = 1 - s * s - t * t; if (q > 0) bag[y * w + x] = Math.max(bag[y * w + x], Math.min(1, q * 1.6)); } }
    for (let y = 0, i = 0; y < h; y++) for (let x = 0, j = ((y + y0) * img.w + x0) * 4; x < w; x++, i++, j += 4) {
      const a = Math.min(1, A[i]); if (a < 0.004) continue; const m = M[i]; let l = Y[i], r = R[i], b = B[i]; const l0 = Y0[i];
      if (m > 0.003) {
        const band = fine[i] - base[i], pore = l - fine[i]; const cut = m * sm * (1 - 0.62 * S.line[i]) * (1 - Math.min(1, S.mole[i] * 1.6)); l = base[i] + band * (1 - cut * 0.9) + pore * (1 - cut * 0.62);
        const lo = big[i]; if (lo < med * 0.82) l += (med * 0.82 - lo) * 0.3 * m * k; /* 얼굴에 진 짙은 그늘 */
        if (bag[i]) { const e = med * 0.94 - base[i]; if (e > 0) l += Math.min(e, 0.09) * 0.55 * bag[i] * m * k; }
        const top = Math.max(med * 1.32, med + 0.09); if (l > top) { const e = (l - top) * 0.42 * m * Math.min(1, k * 1.3); l -= e; }
        /* 붉은 얼룩과 잿빛 번들거림을 둘레 살빛에 맞춘다 */
        const q = Ms[i] > 0.05 ? 1 / Ms[i] : 0; if (q) { const c = m * sm * 0.86 * (1 - Math.min(1, S.mole[i] * 1.6)), ra = Rs[i] * q, ba = Bs[i] * q; r += (ra - r) * c; b += (ba - b) * c; const over = r / Math.max(0.05, l) - (a0 + 0.05); if (over > 0) r -= over * l * 0.45 * m * k; }
      }
      const sk = g !== 1 ? 1 + (g - 1) * a * (m > 0.3 ? 1 : 0.6 + 0.4 * m / 0.3) : 1; if (sk !== 1) { const nl = l * sk / (1 + (sk - 1) * l); const z = Math.min(1.5, nl / Math.max(0.02, l)); l = nl; r *= z; b *= z; }
      if (m > 0.003 || a > 0.02) { const z = Math.max(m, a * 0.7 * Math.min(1, lk[i] * 1.35)); if (pk > 0) { b -= pk * l * z; r -= pk * l * z * 0.35; } if (ye > 0) { r += ye * l * z; b += ye * l * z; } if (pale > 0) { r += pale * l * z * 0.5; b -= pale * l * z * 0.5; } if (deep > 0) { r *= 1 - deep * z; b *= 1 - deep * z * 0.8; } }
      const c2 = 1 + 0.07 * m * k * (1 - deep * 2.8); r *= c2; b *= c2; if (l === l0 && r === R[i] && b === B[i]) continue; const gg = l - (0.2126 * r + 0.0722 * b) / 0.7152; d[j] = (l + r) * 255 + 0.5; d[j + 1] = gg * 255 + 0.5; d[j + 2] = (l + b) * 255 + 0.5;
    }
    /* 뜬 눈은 조금 또렷하게 */
    if (near <= 0) return; const part = (Q, r) => { const m = new Float32Array(n); fillPoly(m, w, h, Q, 1); return soft(m, w, h, Math.max(1, W * r), 2); };
    for (const s of [36, 42]) {
      const open = (Math.hypot(P[s + 1][0] - P[s + 5][0], P[s + 1][1] - P[s + 5][1]) + Math.hypot(P[s + 2][0] - P[s + 4][0], P[s + 2][1] - P[s + 4][1])) / 2 / Math.max(1, Math.hypot(P[s + 3][0] - P[s][0], P[s + 3][1] - P[s][1])); if (open < 0.17) continue;
      const m = part(swell(sub(s, s + 5), 1.05, W * 0.006), 0.008), v = []; for (let i = 0; i < n; i++) if (m[i] > 0.5) v.push(Y[i]); if (v.length < 6) continue; const c = median(v);
      for (let y = 0, i = 0; y < h; y++) for (let x = 0, j = ((y + y0) * img.w + x0) * 4; x < w; x++, i++, j += 4) { const a = m[i] * k * near; if (a < 0.01) continue; const l = luma(d[j], d[j + 1], d[j + 2]) / 255, e = l - c, nl = clamp(l + (e > 0 ? e * 0.22 : e * 0.1) * a + (l - fine[i]) * 0.5 * a, 0, 1), t = nl / Math.max(0.02, l), des = e > 0.03 ? 1 - 0.28 * a : 1; for (let q = 0; q < 3; q++) { const o = d[j + q] / 255; d[j + q] = (nl + (o - l) * t * des) * 255 + 0.5; } }
    }
    { const o = new Float32Array(n); fillPoly(o, w, h, swell(sub(48, 59), 1, 0), 1); if (Math.hypot(P[62][0] - P[66][0], P[62][1] - P[66][1]) > W * 0.012) fillPoly(o, w, h, swell(sub(60, 67), 1.05, 0), 0); const m = soft(o, w, h, Math.max(1, W * 0.012), 2);
      /* 입술: 색을 더하지 않는다. 전체 색 보정으로 살빛보다 유난히 붉어졌으면 원본에서 살과 입술이 벌어진 만큼까지 되돌린다 */
      const redOf = (a, on) => { const v = []; for (let y = 0, i = 0; y < h; y++) for (let x = 0, j = ((y + y0) * img.w + x0) * 4; x < w; x++, i++, j += 4) if (on[i] > 0.6) v.push((a[j] - (a[j + 1] + a[j + 2]) / 2) / Math.max(8, luma(a[j], a[j + 1], a[j + 2]))); return median(v); };
      if (src) {
        const s0 = redOf(src, core), s1 = redOf(d, core), l1 = redOf(d, m), want = s1 + Math.max(0, redOf(src, m) - s0) * clamp(s1 / Math.max(0.02, s0), 0.8, 1.15), cut = l1 > want && l1 > 0.02 ? 1 - clamp(want / l1, 0.55, 1) : 0;
        if (cut > 0.005) for (let y = 0, i = 0; y < h; y++) for (let x = 0, j = ((y + y0) * img.w + x0) * 4; x < w; x++, i++, j += 4) { const a = Math.min(1, m[i]) * cut; if (a < 0.003) continue; const l = luma(d[j], d[j + 1], d[j + 2]); for (let q = 0; q < 3; q++) d[j + q] = l + (d[j + q] - l) * (1 - a) + 0.5; }
      } }
  }

  /* 뿌연 바닥과 비어 있는 밝은 끝을 얼마나 잘라 낼지 */
  function levels(S, night, sunset) {
    const soft = night || sunset, o = { lo: 0, up: 0 }, goal = night ? 0 : sunset ? 214 : 243;
    if (S.p1 > 16) o.lo = Math.round(clamp((S.p1 - 9) / 255 * (soft ? 0.7 : 0.93) / 0.7, 0, 1) * 100);
    if (S.p99 < goal) o.up = Math.round(clamp((1 - S.p99 / goal) * (S.p99 < 110 ? 0.92 : 1) / 0.75, 0, 1) * 100);
    else if (night && S.peak < 225) o.up = Math.round(clamp((1 - S.peak / 225) / 0.75, 0, 0.45) * 100);
    return o;
  }
  function diagnose(img, opt) {
    const s = stats(img), t = tilt(img), nz = noise(img), bl = blurriness(img), I = [], range = s.p99 - s.p1;
    const add = (id, level, value) => I.push({ id, level, value });
    const gray = s.chroma < 2.5; /* 흑백 사진은 색을 건드리지 않는다 */
    /* 노을: 위쪽이 밝고, 밝은 곳이 붉거나 노랗고, 아래는 어둡다 */
    const sunset = !gray && !(opt && opt.people) && s.glow > 0.24 && s.glow > s.low * 2.2 && s.top > s.mid * 1.25 && s.dark > 0.25 && s.mean < 135;
    /* 밤: 대부분 어둡고 작은 불빛만 밝다 */
    const night = !sunset && s.mean < 74 && s.p50 < 62 && s.top < 85 && s.peak > s.p50 * 2.6 && s.peak > 135 && s.p90 < 112;
    const back = !night && s.chroma < 80 && s.dark > 0.26 && s.top - s.mid > 70 && s.top > s.mid * 1.5 && s.mid < 116 && s.p25 < 62 && s.p95 > 165;
    if (Math.abs(t.angle) >= 0.7 && (bl < 0.5 || t.conf > 0.65)) add("tilt", "high", t.angle);
    if (s.clip > 0.03) add("clip", s.clip > 0.18 ? "low" : "mid", s.clip);
    if (sunset) add("sunset", "high", s.glow); else if (back) add("back", "high", s.dark); else if (night) add("night", "mid", s.mean);
    else if (s.mean < 92 && s.p95 < 215) add("dark", "high", s.mean); else if (s.mean > 178 && s.p5 > 45) add("over", s.clip > 0.18 ? "low" : "mid", s.mean);
    if (!night && !sunset && (s.p1 > 48 || (range < 165 && s.p1 > 26))) add("flat", "high", range);
    let kind = "";
    if (!gray && !sunset) {
      /* 뿌옇거나 어두운 사진은 범위를 넓혀 본 다음에 재야 색 치우침이 보인다 */
      const lv = levels(s, night, false), c = !night && lv.lo + lv.up > 20 ? stats(tone(small(img, 200), Object.assign({}, DEFAULTS, lv))).cast : s.cast, rb = c.rb, gm = c.gm; if (Math.max(Math.abs(rb), Math.abs(gm) * 1.6) > (night ? 0.24 : 0.15)) { kind = Math.abs(gm) * 1.6 > Math.abs(rb) ? (gm > 0 ? "green" : "magenta") : rb > 0 ? "warm" : "cool"; add("cast", "high", kind); }
      if (!night && !kind && s.chroma / Math.max(60, range) < 0.085) add("dull", "high", s.chroma);
    }
    if (bl > 0.5) add("blur", bl > 0.72 ? "low" : "mid", bl);
    if (nz > 4.2 && s.clip < 0.3) add("noise", "mid", nz);
    const mood = bl > 0.72 || (nz > 9 && night);
    return { stats: s, tilt: t, noise: nz, blur: bl, night, sunset, back, gray, issues: I, verdict: mood ? "mood" : I.length ? "fix" : "good" };
  }

  /* ---------- 과보정 점검 ---------- */
  function review(before, after, params) {
    const A = stats(before), B = stats(after), p = effective(params), R = [];
    const put = (id, ok, fix) => R.push({ id, ok, fix });
    const gain = B.chroma / Math.max(6, A.chroma), looksBW = params.bw > 50;
    const col = ["sat", "vib"].concat(BANDS.map(([k]) => "s_" + k));
    put("sat", looksBW || !(gain > 1.5 && B.chroma > 34 || B.neon > A.neon + 0.035), Object.fromEntries(col.filter((k) => params[k] > 0).map((k) => [k, Math.round(params[k] * 0.6)])));
    put("halo", p.cla <= 24 && p.shp <= 62, { cla: Math.min(params.cla, 15), shp: Math.min(params.shp, 40) });
    put("black", !(B.p1 > 42 && B.p1 > A.p1 + 20), { fade: Math.round(params.fade * 0.4), sh: Math.round(params.sh * 0.7), blk: Math.max(params.blk, 12) });
    put("white", B.clip <= A.clip + 0.02, { exp: Math.round(params.exp * 0.6), wht: Math.round(params.wht * 0.4), hi: Math.min(params.hi, -30) });
    put("gray", p.hi >= -76, { hi: -60 });
    put("skin", p.nr <= 62 && p.blur <= 55, { nr: Math.min(params.nr, 45), blur: Math.min(params.blur, 40) });
    return { list: R, before: A, after: B };
  }

  /* 한 번에 살리기. 정해 둔 값을 넣는 대신, 작은 그림에 실제로 보정해 보고 결과를 다시 재며 목표에 맞춘다 */
  function small(img, edge) {
    const f = Math.floor(Math.max(img.w, img.h) / edge); if (f < 2) return img;
    const w = Math.floor(img.w / f), h = Math.floor(img.h / f), o = new Uint8ClampedArray(w * h * 4), d = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) { let v = 0; for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) v += d[((y * f + j) * img.w + x * f + i) * 4 + c]; o[(y * w + x) * 4 + c] = v / (f * f); }
    return { w, h, data: o };
  }
  function autofix(img, d) {
    d = d || diagnose(img); const p = Object.assign({}, DEFAULTS), has = (id) => d.issues.some((x) => x.id === id), R = Math.round;
    if (has("tilt")) p.rot = R(-d.tilt.angle * 10) / 10;
    const base = warp(small(img, 330), p), S0 = stats(base), soft = d.night || d.sunset; let s = S0;
    const see = () => (s = stats(tone(base, Object.assign({}, p, { nr: 0, shp: 0 }))));
    /* 1. 범위: 뿌연 바닥을 걷고 비어 있는 밝은 끝을 채운다. 밤과 노을은 조금만 */
    /* 범위는 색을 바로잡은 뒤의 그림에서 다시 잰다 */
    const level = () => { const l = levels(stats(tone(base, Object.assign({}, DEFAULTS, { tmp: p.tmp, tint: p.tint }))), d.night, d.sunset); if (d.back) l.lo = 0; Object.assign(p, l); };
    level();
    if (S0.clip > 0.03) p.hi = -45;
    if (d.back) { p.hi = -45; p.sh = 45; } else if (soft) { p.hi = -18; p.sh = d.night ? 46 : 34; } else if (has("dark")) p.sh = 20;
    /* 2. 흰색을 흰색으로. 남은 치우침을 재며 되풀이한다 */
    if (has("cast")) {
      /* 반씩 좁혀 가며 찾는다. 본래 따뜻하거나 차가운 기운은 조금 남겨 얼굴빛이 창백해지지 않게 한다 */
      const seek = (key, read, dir, max) => { let a = 0, b = 1; for (let i = 0; i < 6; i++) { const m = (a + b) / 2; p[key] = R(dir * m * max); level(); see(); if (read() > 0) a = m; else b = m; } p[key] = R(dir * a * max * (d.night ? 0.5 : 1)); level(); };
      see(); const r0 = s.cast.rb;
      if (Math.abs(r0) > 0.06) seek("tmp", () => s.cast.rb * Math.sign(r0) - 0.05, -Math.sign(r0), 90);
      see(); const m1 = s.cast.gm; if (Math.abs(m1) > 0.04) seek("tint", () => s.cast.gm * Math.sign(m1) - 0.015, Math.sign(m1), 90);
    }
    /* 3. 밝기: 장면에 맞는 밝기까지 */
    const goal = d.night ? clamp(S0.mean * 1.6, 60, 80) : d.sunset ? clamp(S0.mean, 84, 108) : d.back ? clamp(S0.mean, 128, 158) : has("over") ? 160 : clamp(S0.mean, 116, 148);
    for (let i = 0; i < 6; i++) { see(); const e = goal - s.mean; if (Math.abs(e) < 5) break; p.exp = R(clamp(p.exp + e * 0.75, d.back ? -8 : -45, 75)); }
    if (d.back) for (let i = 0; i < 5; i++) { see(); if (s.p25 >= 62 || p.sh >= 100) break; p.sh = R(clamp(p.sh + (68 - s.p25) * 1.2, 45, 100)); }
    /* 4. 대비와 질감 */
    p.con = soft ? 10 : d.back ? 8 : 12; p.cla = d.noise > 4.2 || d.blur > 0.72 ? 0 : has("flat") ? 18 : 12;
    /* 5. 색: 칙칙한 사진일수록 더, 이미 진한 사진은 거의 그대로 */
    if (!d.gray) { see(); const want = d.night ? s.chroma * 1.12 : Math.min(Math.max(s.chroma * 1.12, 27), s.chroma * 2.3); p.vib = 10; for (let i = 0; i < 9; i++) { see(); if (s.chroma >= want * 0.97) break; if (p.vib < 60) p.vib = Math.min(60, p.vib + 12); else p.sat = Math.min(has("dull") ? 55 : 25, p.sat + 11); } }
    /* 6. 선명함과 노이즈. 어두운 사진을 많이 밝히면 노이즈도 함께 커지므로 그만큼 줄인다 */
    const boost = 1 / Math.max(0.2, 1 - p.lo / 100 * 0.7 - p.up / 100 * 0.75) * Math.pow(2, Math.max(0, p.exp) / 100), nz = S0.clip > 0.3 ? 0 : d.noise * boost;
    if (nz > 1.5) p.nr = R(clamp(nz * 6.5, 12, 60)); p.shp = d.blur > 0.72 ? 25 : d.blur > 0.5 ? 55 : d.blur > 0.38 ? 38 : p.nr ? 8 : 18;
    /* 7. 스스로 점검해서 과한 값은 낮춘다 */
    for (let i = 0; i < 4; i++) {
      const bad = review(base, tone(base, p), p).list.filter((x) => !x.ok); if (!bad.length) break;
      for (const b of bad) {
        if (b.id === "sat") { p.vib = R(p.vib * 0.7); p.sat = p.sat > 0 ? R(p.sat * 0.5) : Math.max(-20, p.sat - 6); }
        else if (b.id === "white") { p.exp = R(p.exp - 6); p.up = R(p.up * 0.88); p.hi = Math.min(p.hi, -35); }
        else if (b.id === "black") { p.blk = Math.min(60, p.blk + 10); p.sh = R(p.sh * 0.94); }
        else Object.assign(p, b.fix);
      }
    }
    return p;
  }

  /* 얼굴 찾기는 face.js가 맡는다. 없으면 얼굴 다듬기만 빠진다 */
  function finder() { if (root.Face) return root.Face; if (typeof module !== "undefined" && module.exports) return require("./face.js"); return null; }
  function findFaces(img, params) {
    const F = finder(); if (!F || !F.ready) return []; const p = Object.assign({}, DEFAULTS); for (const k in TONE) if (/^(exp|hi|sh|lo|up|tmp|tint|con)$/.test(k)) p[k] = params[k];
    const o = tone(img, p), L = Math.max(o.w, o.h), at = (P, a, b, r) => { let x = 0, y = 0, s = 0, n = 0; for (let i = a; i <= b; i++) { x += P[i][0]; y += P[i][1]; } x = x / (b - a + 1) * L; y = y / (b - a + 1) * L; for (let v = Math.round(y - r); v <= y + r; v++) for (let u = Math.round(x - r); u <= x + r; u++) if (u >= 0 && v >= 0 && u < o.w && v < o.h) { const j = (v * o.w + u) * 4; s += luma(o.data[j], o.data[j + 1], o.data[j + 2]); n++; } return n ? s / n : 0; };
    /* 눈은 볼보다 어둡다. 그렇지 않으면 얼굴을 닮은 무늬로 본다 */
    const real = (P) => { const r = Math.max(1, Math.abs(P[16][0] - P[0][0]) * L * 0.045), eye = (at(P, 36, 41, r) + at(P, 42, 47, r)) / 2, m = (a, b) => [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2], ck = (at([m(2, 31)], 0, 0, r) + at([m(14, 35)], 0, 0, r)) / 2; return eye < ck * 0.98; };
    return F.find(o).filter((q) => real(q.p)).map((q) => q.p.map((a) => [Math.round(a[0] * 1e4) / 1e4, Math.round(a[1] * 1e4) / 1e4]));
  }
  /* 볼과 코의 밝기(0~1): 가운데 값과 밝은 쪽 값. 가장 큰 얼굴을 따른다 */
  function skinLight(o, faces) {
    let best = null, bw = 0; for (const P of faces) { const q = Math.abs(P[16][0] - P[0][0]); if (q > bw) { bw = q; best = P; } } const L = Math.max(o.w, o.h), v = [], r = Math.max(1, bw * L * 0.07);
    for (const [a, b, t] of [[2, 31, 0.55], [14, 35, 0.55], [29, 29, 0]]) { const cx = (best[a][0] + (best[b][0] - best[a][0]) * t) * L, cy = (best[a][1] + (best[b][1] - best[a][1]) * t) * L; for (let y = Math.max(0, Math.round(cy - r)); y <= Math.min(o.h - 1, cy + r); y++) for (let x = Math.max(0, Math.round(cx - r)); x <= Math.min(o.w - 1, cx + r); x++) { const j = (y * o.w + x) * 4; v.push(luma(o.data[j], o.data[j + 1], o.data[j + 2]) / 255); } }
    if (!v.length) return [0, 0]; v.sort((p, q) => p - q); return [v[v.length >> 1], v[Math.floor(v.length * 0.85)]];
  }
  /* 색 치우침을 바로잡다가 얼굴이 파랗거나 푸르죽죽해지면 그만큼 물러선다. 배경보다 살빛이 먼저다 */
  function skinOff(o, faces) {
    const L = Math.max(o.w, o.h), v = []; for (const P of faces) { const r = Math.max(1, Math.abs(P[16][0] - P[0][0]) * L * 0.08), A = [], B = [];
      for (const [a, b] of [[2, 31], [14, 35]]) { const cx = (P[a][0] * 0.45 + P[b][0] * 0.55) * L, cy = (P[a][1] * 0.45 + P[b][1] * 0.55) * L; for (let y = Math.max(0, Math.round(cy - r)); y <= Math.min(o.h - 1, cy + r); y++) for (let x = Math.max(0, Math.round(cx - r)); x <= Math.min(o.w - 1, cx + r); x++) { const j = (y * o.w + x) * 4, l = Math.max(8, luma(o.data[j], o.data[j + 1], o.data[j + 2])); A.push((o.data[j] - o.data[j + 1]) / l); B.push((o.data[j + 1] - o.data[j + 2]) / l); } }
      if (!A.length) continue; const rg = median(A), gb = median(B), rb = rg + gb, h = gb / Math.max(0.1, rb); v.push(Math.max(0, 0.22 - rb) * 2.5 + (rb > 0.06 ? Math.max(0, 0.25 - h) + Math.max(0, h - 0.62) : 0.6)); }
    return v.length ? median(v) : 0;
  }
  function keepHue(img, p, faces, d) {
    const s = small(img, 420), T0 = p.tmp, C0 = p.tint; let best = null; const see = (tmp, tint) => skinOff(tone(s, Object.assign({}, p, GEO, { nr: 0, shp: 0, tmp, tint })), faces), try_ = (a, b, cost) => { const q = see(a, b) + cost; if (!best || q < best[0] - 0.01) best = [q, a, b]; };
    try_(T0, C0, 0); if (best[0] < 0.03) return;
    if (T0 || C0) for (const f of [0.7, 0.4, 0.15, 0]) try_(Math.round(T0 * f), Math.round(C0 * f), (1 - f) * 0.05);
    const b0 = best; for (const [a, b] of [[8, 0], [0, 8], [8, 8], [16, 8], [16, 16], [0, -8], [-8, 0]]) try_(b0[1] + a, b0[2] + b, (Math.abs(a) + Math.abs(b)) * 0.002);
    p.tmp = best[1]; p.tint = best[2]; if (p.tmp !== T0 && Math.abs(p.tmp) < 6 && Math.abs(p.tint) < 6) d.issues = d.issues.filter((i) => i.id !== "cast");
  }
  /* 사람이 있는 사진은 사람을 뺀 배경만 보고 기울기를 다시 잰다. 돌리다가 얼굴이 잘려 나가면 돌리지 않는다 */
  function keepLevel(img, d, faces) {
    const L = Math.max(img.w, img.h), body = faces.map((P) => { const xs = P.map((q) => q[0] * L / img.w), ys = P.map((q) => q[1] * L / img.h), a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), e = Math.max(...ys), w = b - a; return [a - w * 1.1, c - (e - c) * 0.7, b + w * 1.1, 1]; });
    const t = tilt(img, body), safe = (a) => { const g = geometry(img.w, img.h, Object.assign({}, DEFAULTS, { rot: a })); return faces.every((P) => { const w = Math.abs(P[16][0] - P[0][0]) * L, up = P[27][1] - P[8][1]; return [[P[0][0], P[0][1]], [P[16][0], P[16][1]], [P[8][0], P[8][1]], [P[27][0], P[27][1] + up * 0.75]].every((q) => { const o = g.toOut(q[0], q[1]), mx = 0.02, was = [q[0] * L / img.w, q[1] * L / img.h]; return [0, 1].every((k) => (o[k] > mx && o[k] < 1 - mx) || was[k] < mx || was[k] > 1 - mx) && w > 0; }); }); };
    const ok = t.angle && Math.sign(t.angle) === Math.sign(d.tilt.angle) && Math.abs(t.angle - d.tilt.angle) < 2 && Math.abs(t.angle) >= 0.7 && Math.abs(t.angle) <= 7 && safe(-t.angle);
    if (ok) d.tilt = t; else { d.tilt = Object.assign({}, d.tilt, { angle: 0 }); d.issues = d.issues.filter((i) => i.id !== "tilt"); if (!d.issues.length) d.verdict = "good"; } return d;
  }
  /* 사진을 밝히더라도 제대로 찍힌 얼굴의 피부색까지 허옇게 만들지 않는다 */
  function keepSkin(img, p, faces) {
    const s = small(img, 420), flat = Object.assign({}, p, GEO, { nr: 0, shp: 0 }), over = (v) => v[0] > top || v[1] > hot, [y0, h0] = skinLight(s, faces), top = Math.max(0.45, y0 * 1.03), hot = Math.max(0.55, h0 * 1.03), see = () => skinLight(tone(s, Object.assign(flat, { exp: p.exp, sh: p.sh, up: p.up })), faces);
    for (let i = 0; i < 30 && over(see()); i++) { if (p.exp > 4) p.exp = Math.round(p.exp - 7); else if (p.sh > 10) p.sh = Math.round(p.sh * 0.78); else if (p.up > 6) p.up = Math.round(p.up * 0.75); else break; }
  }
  /* 사진 한 장을 살펴보고 바로 살릴 값까지 낸다. 새어 든 빛을 먼저 걷은 그림으로 나머지를 진단한다 */
  /* quick: 그려 넣은 예시처럼 빛샘도 얼굴도 없는 그림은 그 둘을 찾지 않는다 */
  function rescue(img, fix, quick) {
    let diag = diagnose(img); const L = quick ? { found: [] } : light(img, diag), hit = L.found, own = Object.assign({}, OWN); let base = img;
    if (hit.length) { if (hit.some((k) => k !== "halo")) own.leak = 100; if (hit.includes("halo")) own.halo = 100; base = unlight(img, L, own); const first = diag; diag = diagnose(base); diag.issues = diag.issues.filter((i) => i.id !== "clip" || first.issues.some((j) => j.id === "clip")); diag.issues.unshift(...hit.map((k) => ({ id: k, level: k === "leak" ? "mid" : "high", value: 0 }))); if (diag.verdict === "good") diag.verdict = "fix"; }
    let auto = autofix(base, diag); const faces = quick ? [] : findFaces(base, auto); if (faces.length) { own.face = 60;
      /* 가까이 찍은 사람은 노을 사진으로 보지 않는다. 살빛이 노을빛으로 읽히기 때문이다 */
      const near = faces.some((P) => Math.abs(P[16][0] - P[0][0]) > 0.11); if (near && diag.sunset) { const it = diag.issues.filter((i) => ["leak", "veil", "halo"].includes(i.id)); diag = diagnose(base, { people: true }); diag.issues.unshift(...it); if (it.length && diag.verdict === "good") diag.verdict = "fix"; auto = null; }
      if (diag.issues.some((i) => i.id === "tilt")) { keepLevel(base, diag, faces); auto = null; } auto = auto || autofix(base, diag);
      if (!diag.gray) keepHue(base, auto, faces, diag); if (faces.some((P) => Math.abs(P[16][0] - P[0][0]) > 0.035)) keepSkin(base, auto, faces); if (near) auto.shp = Math.min(auto.shp, 30);
    }
    return { diag, ex: { light: { leak: L.leak, halo: L.halo }, faces }, own, params: fix ? Object.assign(auto, own) : null };
  }
  /* ex: 이 사진에서 찾아낸 빛샘 지도와 얼굴 자리 {light, faces} */
  function render(img, params, heals, ex) {
    const e = ex || {}; let faces = null, a = unlight(applyHeals(img, heals), e.light, params);
    if (params.face > 0 && e.faces && e.faces.length) { const g = geometry(img.w, img.h, params), b = warp(a, params); faces = e.faces.map((P) => P.map((q) => { const o = g.toOut(q[0], q[1]); return [o[0] * b.w, o[1] * b.h]; })); a = b; } else a = warp(a, params);
    return tone(a, params, faces);
  }

  const Engine = { light, unlight, retouch, findFaces, DEFAULTS, GEO, TONE, OWN, BANDS, ASP, clamp, geometry, warp, tone, render, diagnose, autofix, rescue, review, stats, tilt, noise, blurriness, makeHeal, applyHeals };
  Engine.factory = EngineFactory; /* 파일로 워커를 못 만들 때 같은 코드를 Blob으로 넘긴다 */
  if (typeof module !== "undefined" && module.exports) module.exports = Engine;
  else root.Engine = Engine;
  if (typeof WorkerGlobalScope !== "undefined" && root instanceof WorkerGlobalScope) {
    root.onmessage = (e) => {
      const { id, img, params, heals, ex, plain, auto, fix, quick, model } = e.data;
      try {
        if (model) { if (!root.Face && root.importScripts) root.importScripts("face.js"); root.Face.load(model); root.postMessage({ id, img: { ok: true } }); return; }
        if (auto) { root.postMessage({ id, img: rescue(img, fix, quick) }); return; } let o = plain ? warp(img, params) : render(img, params, heals, ex); if (o === img) o = { w: img.w, h: img.h, data: new Uint8ClampedArray(img.data) }; root.postMessage({ id, img: o }, [o.data.buffer]);
      } catch (err) { root.postMessage({ id, error: String(err && err.message || err) }); }
    };
  }
})(typeof self !== "undefined" ? self : this);
