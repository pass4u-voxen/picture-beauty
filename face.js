/* 얼굴 찾기. 작은 신경망 두 개를 이 기기 안에서 바로 계산한다. 누구인지는 알아보지 않고 얼굴의 위치만 찾는다.
   모델: face-api.js(MIT License, Copyright (c) 2018 Vincent Mühler)의 tiny_face_detector와 face_landmark_68_tiny */
(function FaceFactory(root) {
  "use strict";
  const DET = [["c", 3, 16, .009007044399485869, -1.2069439495311063], ["b", 16, 0, .005263455241334205, -.9211046672334858],
    ["d", 16, 0, .004001977630690033, -.5042491814669441], ["p", 16, 32, .013836609615999109, -1.411334180831909], ["b", 32, 0, .0015159862590771096, -.30926119685173037],
    ["d", 32, 0, .002666276225856706, -.317286870876948], ["p", 32, 64, .015265831292844286, -1.6792414422128714], ["b", 64, 0, .0020280554598453, -.37113414915168985],
    ["d", 64, 0, .006100742489683862, -.8907084034938438], ["p", 64, 128, .016276211832083907, -2.0508026908425725], ["b", 128, 0, .003394414279975143, -.7637432129944072],
    ["d", 128, 0, .006716050119961009, -.8059260143953211], ["p", 128, 256, .021875603993733724, -2.8875797271728514], ["b", 256, 0, .0041141652009066415, -.8187188749804216],
    ["d", 256, 0, .008423839597141042, -.9013508368940915], ["p", 256, 512, .030007277283014035, -3.8709387695088107], ["b", 512, 0, .008402082966823203, -1.4871686851277068],
    ["p", 512, 25, .028336129469030042, -4.675461362389957], ["b", 25, 0, .002268134028303857, -.41053225912299807]];
  const MARK = [
    ["c", 3, 32, 0.008194216092427571, -0.9423348506291708], ["b", 32, 0, 0.006839508168837603, -0.8412595047670252], ["d", 32, 0, 0.009194007106855804, -1.2779669878529567], ["p", 32, 32, 0.0036026100317637128, -0.3170296827952067], ["b", 32, 0, 0.000740380117706224, -0.06367269012273527], ["d", 32, 0, 1, 0], ["p", 32, 32, 1, 0], ["b", 32, 0, 0.0037702228508743585, -0.6220867703942692], ["d", 32, 0, 0.0033707996209462483, -0.421349952618281], ["p", 32, 64, 0.014611541991140328, -1.8556658328748217], ["b", 64, 0, 0.002832523046755323, -0.30307996600281956], ["d", 64, 0, 0.006593170586754294, -0.6329443763284123], ["p", 64, 64, 0.012215249211180444, -1.6001976466646382], ["b", 64, 0, 0.002384825547536214, -0.3028728445370992], ["d", 64, 0, 0.005859645441466687, -0.7617539073906693], ["p", 64, 64, 0.013121426806730382, -1.7845140457153321], ["b", 64, 0, 0.0032247188044529336, -0.46435950784122243], ["d", 64, 0, 0.002659512618008782, -0.32977956463308894], ["p", 64, 128, 0.015499923743453681, -1.9839902391620712], ["b", 128, 0, 0.0032450980999890497, -0.522460794098237], ["d", 128, 0, 0.005911862382701799, -0.792189559282041], ["p", 128, 128, 0.021025861478319356, -2.2077154552235325], ["b", 128, 0, 0.00349616945958605, -0.46149436866535865], ["d", 128, 0, 0.008104994250278847, -1.013124281284856], ["p", 128, 128, 0.029337059282789044, -3.5791212325002633], ["b", 128, 0, 0.0038808938334969913, -0.4230174278511721], ["p", 128, 136, 0.014016061670639936, -1.8921683255363912], ["b", 136, 0, 0.0029505149698724935, 0.088760145008564]];
  const ANCHOR = [[1.603231, 2.094468], [6.041143, 7.080126], [2.882459, 3.518061], [4.266906, 5.178857], [9.041765, 10.66308]];
  let net = null;
  function read(spec, bytes, off) {
    const out = [];
    for (const [k, a, b, s, m] of spec) { const n = k === "c" ? 9 * a * b : k === "d" ? 9 * a : k === "p" ? a * b : a, w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = bytes[off + i] * s + m; off += n; out.push(w); }
    return [out, off];
  }
  function load(buf) { const u = new Uint8Array(buf), [d, o] = read(DET, u, 0), [m, e] = read(MARK, u, o); if (e !== u.length) throw new Error("model size"); net = { d, m }; }

  /* 배열은 모두 높이, 너비, 채널 순서 */
  function conv3(x, F, B, no, st, p0, oh, ow) {
    const { h, w, c, d } = x, o = new Float32Array(oh * ow * no);
    for (let y = 0; y < oh; y++) for (let q = 0; q < ow; q++) {
      const t = (y * ow + q) * no;
      if (c === 3 && y * st >= p0 && q * st >= p0 && y * st - p0 + 2 < h && q * st - p0 + 2 < w) { /* 가장자리가 아니면 한 줄 아홉 값을 한꺼번에 더한다 */
        for (let j = 0; j < 3; j++) { const s = ((y * st + j - p0) * w + q * st - p0) * 3, f = j * 9 * no, a = d[s], b = d[s + 1], e = d[s + 2], g = d[s + 3], l = d[s + 4], m = d[s + 5], r = d[s + 6], u = d[s + 7], v = d[s + 8]; for (let n = 0; n < no; n++) { const z = f + n; o[t + n] += a * F[z] + b * F[z + no] + e * F[z + 2 * no] + g * F[z + 3 * no] + l * F[z + 4 * no] + m * F[z + 5 * no] + r * F[z + 6 * no] + u * F[z + 7 * no] + v * F[z + 8 * no]; } }
        for (let n = 0; n < no; n++) o[t + n] += B[n]; continue;
      }
      for (let j = 0; j < 3; j++) { const yy = y * st + j - p0; if (yy < 0 || yy >= h) continue; for (let i = 0; i < 3; i++) { const xx = q * st + i - p0; if (xx < 0 || xx >= w) continue;
        for (let k = 0; k < c; k++) { const v = d[(yy * w + xx) * c + k], f = ((j * 3 + i) * c + k) * no; for (let n = 0; n < no; n++) o[t + n] += v * F[f + n]; } } }
      for (let n = 0; n < no; n++) o[t + n] += B[n];
    }
    return { h: oh, w: ow, c: no, d: o };
  }
  function depth(x, F, st, p0) {
    const { h, w, c, d } = x, oh = Math.ceil(h / st), ow = Math.ceil(w / st), o = new Float32Array(oh * ow * c);
    for (let y = 0; y < oh; y++) for (let q = 0; q < ow; q++) { const t = (y * ow + q) * c;
      for (let j = 0; j < 3; j++) { const yy = y * st + j - p0; if (yy < 0 || yy >= h) continue; for (let i = 0; i < 3; i++) { const xx = q * st + i - p0; if (xx < 0 || xx >= w) continue; const s = (yy * w + xx) * c, f = (j * 3 + i) * c; for (let k = 0; k < c; k++) o[t + k] += d[s + k] * F[f + k]; } } }
    return { h: oh, w: ow, c, d: o };
  }
  function point(x, F, B, no) {
    const { h, w, c, d } = x, N = h * w, o = new Float32Array(N * no);
    const n1 = no, n2 = no * 2, n3 = no * 3, n4 = no * 4, n5 = no * 5, n6 = no * 6, n7 = no * 7, c8 = c - c % 8;
    for (let i = 0; i < N; i++) {
      const t = i * no, s = i * c; for (let k = 0; k < c8; k += 8) { const f = k * no, q = s + k, a = d[q], b = d[q + 1], e = d[q + 2], g = d[q + 3], l = d[q + 4], m = d[q + 5], r = d[q + 6], u = d[q + 7]; for (let n = 0; n < no; n++) { const z = f + n; o[t + n] += a * F[z] + b * F[z + n1] + e * F[z + n2] + g * F[z + n3] + l * F[z + n4] + m * F[z + n5] + r * F[z + n6] + u * F[z + n7]; } }
      for (let k = c8; k < c; k++) { const v = d[s + k], f = k * no; for (let n = 0; n < no; n++) o[t + n] += v * F[f + n]; } for (let n = 0; n < no; n++) o[t + n] += B[n];
    }
    return { h, w, c: no, d: o };
  }
  const leaky = (x) => { const d = x.d; for (let i = 0; i < d.length; i++) if (d[i] < 0) d[i] *= 0.1; return x; }, relu = (x) => { const d = x.d; for (let i = 0; i < d.length; i++) if (d[i] < 0) d[i] = 0; return x; };
  const add = (...a) => { const o = Float32Array.from(a[0].d); for (let k = 1; k < a.length; k++) { const b = a[k].d; for (let i = 0; i < o.length; i++) o[i] += b[i]; } return { h: a[0].h, w: a[0].w, c: a[0].c, d: o }; };
  function pool(x, st) {
    const { h, w, c, d } = x, oh = Math.ceil(h / st), ow = Math.ceil(w / st), o = new Float32Array(oh * ow * c);
    for (let y = 0; y < oh; y++) for (let q = 0; q < ow; q++) { const y0 = y * st, x0 = q * st, y1 = Math.min(h - 1, y0 + 1), x1 = Math.min(w - 1, x0 + 1), a = (y0 * w + x0) * c, b = (y0 * w + x1) * c, e = (y1 * w + x0) * c, f = (y1 * w + x1) * c, t = (y * ow + q) * c; for (let k = 0; k < c; k++) o[t + k] = Math.max(d[a + k], d[b + k], d[e + k], d[f + k]); }
    return { h: oh, w: ow, c, d: o };
  }
  /* 원본의 네모 하나를 원하는 크기로 옮긴다. 사진 밖은 null을 돌려 바탕값으로 둔다 */
  function sample(img, x0, y0, sw, sh, w, h, mean, div) {
    const o = new Float32Array(w * h * 3), D = img.data, W = img.w, H = img.h, kx = sw / w, ky = sh / h, nx = Math.max(1, Math.min(6, Math.round(Math.abs(kx)))), ny = Math.max(1, Math.min(6, Math.round(ky)));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const fx = x0 + (x + (i + 0.5) / nx) * kx - 0.5, fy = y0 + (y + (j + 0.5) / ny) * ky - 0.5; if (fx < -1 || fy < -1 || fx > W || fy > H) continue;
        const ax = Math.min(W - 1, Math.max(0, fx)), ay = Math.min(H - 1, Math.max(0, fy)), u = ax | 0, v = ay | 0, u1 = Math.min(W - 1, u + 1), v1 = Math.min(H - 1, v + 1), tx = ax - u, ty = ay - v, A = (v * W + u) * 4, B = (v * W + u1) * 4, C = (v1 * W + u) * 4, E = (v1 * W + u1) * 4, p = (1 - tx) * (1 - ty), q = tx * (1 - ty), s = (1 - tx) * ty, t = tx * ty;
        r += D[A] * p + D[B] * q + D[C] * s + D[E] * t; g += D[A + 1] * p + D[B + 1] * q + D[C + 1] * s + D[E + 1] * t; b += D[A + 2] * p + D[B + 2] * q + D[C + 2] * s + D[E + 2] * t;
      }
      const n = nx * ny, k = (y * w + x) * 3; o[k] = (r / n - mean[0]) / div; o[k + 1] = (g / n - mean[1]) / div; o[k + 2] = (b / n - mean[2]) / div;
    }
    return { h, w, c: 3, d: o };
  }
  const sig = (v) => 1 / (1 + Math.exp(-v));
  /* mirror: 좌우를 뒤집어 본다. 좌표도 뒤집힌 그대로다. raw: 상자 대신 마지막 층의 특징(512가지)을 돌려준다 */
  function scan(img, x0, y0, sw, sh, edge, th, mirror, raw) {
    const k = edge / Math.max(sw, sh), w = Math.max(64, Math.ceil(sw * k / 32) * 32), h = Math.max(64, Math.ceil(sh * k / 32) * 32), P = net.d; let x = sample(img, mirror ? x0 + w / k : x0, y0, mirror ? -w / k : w / k, h / k, w, h, [117.001, 114.697, 97.404], 256);
    x = leaky(conv3(x, P[0], P[1], 16, 1, 0, h - 2, w - 2)); x = pool(x, 2);
    for (let i = 0; i < 5; i++) { const no = 32 << i; x = leaky(point(depth(x, P[2 + i * 3], 1, 1), P[3 + i * 3], P[4 + i * 3], no)); x = pool(x, i < 4 ? 2 : 1); }
    if (raw) return x; x = point(x, P[17], P[18], 25); const out = [], cell = 32 / k;
    for (let y = 0; y < x.h; y++) for (let q = 0; q < x.w; q++) for (let a = 0; a < 5; a++) {
      const o = (y * x.w + q) * 25 + a * 5, s = sig(x.d[o + 4]); if (s < th) continue;
      const cx = x0 + (q + sig(x.d[o])) * cell, cy = y0 + (y + sig(x.d[o + 1])) * cell, bw = Math.exp(x.d[o + 2]) * ANCHOR[a][0] * cell, bh = Math.exp(x.d[o + 3]) * ANCHOR[a][1] * cell; out.push({ s, x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh });
    }
    return out;
  }
  function nms(list, t) {
    list.sort((a, b) => b.s - a.s); const keep = [];
    for (const a of list) { if (keep.every((b) => { const iw = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), ih = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y); if (iw <= 0 || ih <= 0) return true; const i = iw * ih; return i / (a.w * a.h + b.w * b.h - i) < t && i / Math.min(a.w * a.h, b.w * b.h) < 0.6; })) keep.push(a); }
    return keep;
  }
  function marks(img, b) {
    const S = 112, x0 = Math.max(0, Math.floor(b.x)), y0 = Math.max(0, Math.floor(b.y)), w = Math.floor(Math.min(img.w, b.x + b.w)) - x0, h = Math.floor(Math.min(img.h, b.y + b.h)) - y0; if (w < 6 || h < 6) return null;
    const L = Math.max(w, h), iw = Math.round(S * w / L), ih = Math.round(S * h / L), mx = (S - iw) >> 1, my = (S - ih) >> 1, mean = [122.782, 117.001, 104.298], q = sample(img, x0, y0, w, h, iw, ih, mean, 255), d = new Float32Array(S * S * 3);
    for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) d[i * 3 + c] = -mean[c] / 255; for (let y = 0; y < ih; y++) d.set(q.d.subarray(y * iw * 3, (y + 1) * iw * 3), ((y + my) * S + mx) * 3);
    const P = net.m; let x = { h: S, w: S, c: 3, d }, i = 0;
    for (const no of [32, 64, 128]) {
      let o1; if (no === 32) { o1 = relu(conv3(x, P[0], P[1], 32, 2, 0, 56, 56)); i = 2; } else { o1 = relu(point(depth(x, P[i], 2, 0), P[i + 1], P[i + 2], no)); i += 3; }
      const o2 = point(depth(o1, P[i], 1, 1), P[i + 1], P[i + 2], no); i += 3; const o3 = point(depth(relu(add(o1, o2)), P[i], 1, 1), P[i + 1], P[i + 2], no); i += 3; x = relu(add(o1, o2, o3));
    }
    const f = new Float32Array(128), out = new Float32Array(136), W = P[i], B = P[i + 1]; for (let j = 0; j < 196; j++) for (let c = 0; c < 128; c++) f[c] += x.d[j * 128 + c] / 196;
    for (let c = 0; c < 128; c++) for (let n = 0; n < 136; n++) out[n] += f[c] * W[c * 136 + n]; const pts = [];
    for (let n = 0; n < 68; n++) pts.push([x0 + ((out[n * 2] + B[n * 2]) * S - mx) / iw * w, y0 + ((out[n * 2 + 1] + B[n * 2 + 1]) * S - my) / ih * h]); return pts;
  }
  /* 큰 얼굴과 작은 얼굴을 나눠 훑고, 눈과 입의 자리가 사람 얼굴다운 것만 남긴다. 좌표는 긴 변을 1로 본 값 */
  const mid = (P, a, b) => { let x = 0, y = 0; for (let i = a; i <= b; i++) { x += P[i][0]; y += P[i][1]; } return [x / (b - a + 1), y / (b - a + 1)]; };
  /* 상자 하나에서 눈, 코, 입 자리를 재고 사람 얼굴다운지 본다 */
  function shape(img, b, L) {
    if (b.w < L * 0.014 || b.w < 9) return null; const P = [], jit = [[0, 0, 1], [0.05, 0, 1.08], [-0.05, 0.03, 1.08]].map(([dx, dy, k]) => marks(img, { x: b.x + b.w * (dx + (1 - k) / 2), y: b.y + b.h * (dy + (1 - k) / 2), w: b.w * k, h: b.h * k })).filter(Boolean); if (!jit.length) return null;
    for (let i = 0; i < 68; i++) { let x = 0, y = 0; for (const j of jit) { x += j[i][0]; y += j[i][1]; } P.push([x / jit.length, y / jit.length]); }
    const a = mid(P, 36, 41), c = mid(P, 42, 47), m = mid(P, 48, 67), ex = c[0] - a[0], ey = c[1] - a[1], de = Math.hypot(ex, ey), cx = (a[0] + c[0]) / 2, cy = (a[1] + c[1]) / 2, dn = (ex * (m[1] - cy) - ey * (m[0] - cx)) / de, sd = (ex * (m[0] - cx) + ey * (m[1] - cy)) / de;
    return de < b.w * 0.2 || de > b.w * 0.75 || dn < de * 0.55 || dn > de * 2.4 || Math.abs(sd) > de * 0.9 || Math.abs(ey) > Math.abs(ex) * 1.2 ? null : P;
  }
  /* 개나 고양이 얼굴도 눈, 코, 입 자리가 비슷해서 사람으로 보인다. 얼굴 자리를 두 크기와 좌우로 다시 보고, 신경망의 마지막 층이 본 특징으로 사람과 동물을 가른다.
     KIND는 사람 얼굴 433개와 동물 얼굴 138개로 맞춘 무게다. 점수가 높을수록 사람이고, 헷갈리면 사람 쪽으로 둔다 */
  const KIND = "EvkhAPcA9P5IDAD/+RQCAfwf+An31tv95ikJ6MUR+uwDEugPzOfx9gjp5hgH4OHethBH69AC/fL3BfnhD+Ms5g4O/P38ODIXB8f+6wD4xyQRBeoqNsX7A/gFCgbuENn5FwIM7kLy7Yoj79v26Rb/B/rt4uPe4vzj5vQC/QzG/+7auDSd4fLn4jTM9iyu59cP9P4LAgfxB/H71TgC/P/QH/4O7hofBQ7W8gYEAAQ68fPmHyES9ePK7Pv3Dtr0MvomBPv/7usoCOHSD+Lzx+/s1wP/9wb6HvH6+tb0BPUM4hXzI90D69jd6eULA9789/H67+7jCPgJFur9BMoGDiny+QEE8dj36vL/8fD0Ae/nTPsk+eIHEff7//njAPLsBffP4PDoLNve9/HyMd7z6yHrAv3P+D4uNdsX1CUz/dwZx/7vCQkE7fLd7gAU7RG8/wHrAajlE/PhEOPzACL/+CrOLgv99u/97O7pAOcAxy7a8u8DGvvw/BUZ6PriBtbp9kD56g7y3Ms/Ci4F/T0CAfrjBO4Izwje6RDs0/xi3/LzD9ni8vvx8fn43zj64x72+Sny8BYeWehbBDUDAf8KEuu2BAP5Gv79LRcE8+T9Hu3yKrcXHOcj+gkf69URVyoPBfcGG+4WB8Ho6PIKD+ID8e72BBAJ79z5owDm2evv4v+yICkl2uQl9wPq/g98zAMiHfbxCRPoBfHKFwi3Iy7g+OajFlwmFurm2w7TLgIXF+0CvSKB7ETx//7x1wYZ99UiEPyq/hEE2w8a+C7/ueXJ/QzU/g0m+g0jAuoP3Pwkx+4XAgfXDSDQH/0ZKxPl+PfBHCEyPfMsyPMP9Vi46h70BefuDe8POQH6MtUlJjDdM/zT+v8JKhAA7N8DFPEaIvfsIAzO4Cj7Avu8Ax7zAPngCv/vGgIrLQEx5e0J5Qju5QIY/uXuHxQXIyKy7A8K+u789e2jAvTfQxj48gq9+gv27+HFIfkH+SAGthv4HwsWD7EGLi/6/Rv+/ewb3VAB0OnqRgn06hFCDjDfAxP5Dh32CqEW5ATgAx7gFPXy0U4EA88ICRL15rkG4fb68BEG6PIdB/js+yfZGOca7wkJFTkR6ADyudH56PER87okAQys/OwSEvX8ugwS0gT5w/btOerc+ftO2gsCAfn/6Oc+vRjvV0HIBvYLD/zB/P0R+90C9+jLEgH8Dy+9AhkQKRb5Rfwp9/sk2f3eDdImAfr4v/sg1u/2zAMHyfgBwPIRLuknB+sLKPQwBiZR70bu9d/U//IU/+Yc+u8SEwLFJvsjBBb35sIHEu7w59/u/d4L9ytELwQGE8cbIPY4+/sGBOMR2Av4DOfzCvrjHwWp3Sf3AjHp5P5COA==", KIND_K = 0.0014988536342015624, KIND_B = -1.103925357643222, KIND_MIN = -0.25;
  let kind = null;
  function human(img, P) {
    if (!kind) { const t = atob(KIND); kind = Float32Array.from(t, (c) => (c.charCodeAt(0) << 24 >> 24) * KIND_K); }
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const q of P) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    const bw = Math.max(x1 - x0, y1 - y0), X = (x0 + x1) / 2 - bw, Y = (y0 + y1) / 2 - bw * 1.05; let s = KIND_B;
    /* 얼굴은 가운데 칸에 들어온다. 128이면 4x4칸, 192면 6x6칸 가운데 네 칸을 고르게 본다 */
    for (const [e, a, off] of [[128, 1, 0], [192, 2, 512]]) for (const m of [false, true]) { const f = scan(img, X, Y, bw * 2, bw * 2, e, 1, m, true); for (let y = a; y < a + 2; y++) for (let x = a; x < a + 2; x++) for (let c = 0, i = (y * f.w + x) * 512; c < 512; c++) s += f.d[i + c] * kind[off + c] / 8; }
    return s >= KIND_MIN;
  }
  /* 고개를 기울인 얼굴은 사진을 돌려 놓고 찾는다 */
  function turn(img, a, edge) {
    const k = Math.min(1, edge / Math.max(img.w, img.h)), c = Math.cos(a), s = Math.sin(a), w = Math.ceil((img.w * Math.abs(c) + img.h * Math.abs(s)) * k), h = Math.ceil((img.w * Math.abs(s) + img.h * Math.abs(c)) * k), o = new Uint8ClampedArray(w * h * 4), D = img.data, f = Math.max(1, Math.round(1 / k)), back = (x, y) => { const u = (x - w / 2) / k, v = (y - h / 2) / k; return [u * c + v * s + img.w / 2, -u * s + v * c + img.h / 2]; };
    for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j += 4) { const q = back(x + 0.5, y + 0.5); let r = 0, g = 0, b = 0, n = 0; for (let v = 0; v < f; v++) for (let u = 0; u < f; u++) { const X = Math.floor(q[0] + u - (f - 1) / 2), Y = Math.floor(q[1] + v - (f - 1) / 2); if (X < 0 || Y < 0 || X >= img.w || Y >= img.h) continue; const i = (Y * img.w + X) * 4; r += D[i]; g += D[i + 1]; b += D[i + 2]; n++; } if (n) { o[j] = r / n; o[j + 1] = g / n; o[j + 2] = b / n; } else { o[j] = 117; o[j + 1] = 115; o[j + 2] = 97; } o[j + 3] = 255; }
    return { img: { w, h, data: o }, back, k };
  }
  function find(img) {
    if (!net) return [];
    const L = Math.max(img.w, img.h), all = scan(img, 0, 0, img.w, img.h, 416, 0.5); if (L > 520) for (const b of scan(img, 0, 0, img.w, img.h, Math.min(864, L), 0.6)) all.push(b);
    /* 셀카처럼 화면을 가득 채운 얼굴은 둘레에 여백을 두고 작게 봐야 보인다 */
    for (const [e, th] of [[288, 0.5], [192, 0.6]]) for (const b of scan(img, -img.w * 0.35, -img.h * 0.35, img.w * 1.7, img.h * 1.7, e, th)) if (b.w > L * 0.24) all.push(b);
    const out = [], add = (P, s, w) => { const c = mid(P, 27, 35); if (out.some((o) => { const q = mid(o.p, 27, 35); return Math.hypot(q[0] - c[0] / L, q[1] - c[1] / L) < Math.max(o.w, w / L) * 0.6; })) return; out.push({ s, w: w / L, p: P.map((q) => [q[0] / L, q[1] / L]) }); };
    for (const b of nms(all, 0.35).slice(0, 24)) { const P = shape(img, b, L); if (P && human(img, P)) add(P, b.s, b.w); }
    for (const a of [-0.52, 0.52]) { const t = turn(img, a, 900), T = Math.max(t.img.w, t.img.h); for (const b of nms(scan(t.img, 0, 0, t.img.w, t.img.h, Math.min(704, T), 0.62), 0.35).slice(0, 12)) { const P = shape(t.img, b, T); if (P && human(t.img, P)) add(P.map((q) => t.back(q[0], q[1])), b.s, b.w / t.k); } }
    return out;
  }
  const Face = { load, find, scan, nms, marks, get ready() { return !!net; }, factory: FaceFactory };
  if (typeof module !== "undefined" && module.exports) module.exports = Face; else root.Face = Face;
})(typeof self !== "undefined" ? self : this);
