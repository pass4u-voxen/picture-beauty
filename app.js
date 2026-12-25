/* 화면. 사진 한 장을 받아 알아서 살리고, 원본과 비교해 보여 주고, 내려받게 한다. 보정 계산은 engine.js, 얼굴 찾기는 face.js에 있다. */
(function () {
  "use strict";
  const E = window.Engine, D = E.DEFAULTS, $ = (id) => document.getElementById(id);
  const PROXY = 1100, SHOW = 2200, MAXPIX = 12e6, MAXEDGE = 4096;

  /* ---------- 작은 도구 ---------- */
  const newCanvas = (w, h) => { const c = document.createElement("canvas"); c.width = Math.round(w); c.height = Math.round(h); return c; };
  const pixels = (c) => { const i = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height); return { w: c.width, h: c.height, data: i.data }; };
  function put(c, img) { if (c.width !== img.w || c.height !== img.h) { c.width = img.w; c.height = img.h; } c.getContext("2d").putImageData(new ImageData(img.data, img.w, img.h), 0, 0); return c; }
  function fit(src, sw, sh, edge) {
    /* 크게 줄일 때는 절반씩 나눠 줄여야 자잘한 무늬가 깨지지 않는다 */
    const k = Math.min(1, edge / Math.max(sw, sh)), w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k)); let cur = src, cw = sw, ch = sh;
    while (cw * 0.5 > w * 1.05) { const c = newCanvas(cw / 2, ch / 2), g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(cur, 0, 0, c.width, c.height); cur = c; cw = c.width; ch = c.height; }
    const c = newCanvas(w, h), g = c.getContext("2d", { willReadFrequently: true }); g.imageSmoothingQuality = "high"; g.drawImage(cur, 0, 0, w, h); return c;
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const toBlob = (c, q) => new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("blob"))), "image/jpeg", q));

  /* ---------- 계산을 맡는 워커. 못 만들면 같은 코드를 화면에서 돌린다 ---------- */
  const Calc = (() => {
    let w = null, seq = 0; const jobs = new Map(), api = { mode: "", run: (m) => (w ? send(w, m) : local(m)) };
    const local = (m) => new Promise((ok) => setTimeout(() => { if (m.auto) { ok(E.rescue(m.img, m.fix)); return; } const o = m.plain ? E.warp(m.img, m.params) : E.render(m.img, m.params, m.heals, m.ex); ok(o === m.img ? { w: o.w, h: o.h, data: new Uint8ClampedArray(o.data) } : o); }, 0));
    const attach = (k) => { k.onmessage = (e) => { const j = jobs.get(e.data.id); if (!j) return; jobs.delete(e.data.id); e.data.error ? j.no(new Error(e.data.error)) : j.ok(e.data.img); }; };
    const send = (k, m) => new Promise((ok, no) => { const id = ++seq; jobs.set(id, { ok, no }); try { k.postMessage(Object.assign({ id }, m)); } catch (e) { jobs.delete(id); no(e); } });
    async function probe(make) {
      let k; try { k = make(); } catch (e) { return null; }
      attach(k); const tiny = { w: 8, h: 8, data: new Uint8ClampedArray(256) };
      const dead = new Promise((r) => { k.onerror = (e) => { if (e.preventDefault) e.preventDefault(); r(null); }; setTimeout(() => r(null), 4000); });
      const r = await Promise.race([send(k, { img: tiny, params: D, heals: [] }).catch(() => null), dead]);
      if (r) { k.onerror = null; return k; } k.terminate(); return null;
    }
    api.ready = (async () => {
      w = await probe(() => new Worker("engine.js"));
      /* 얼굴 찾기 모델도 함께 넘긴다. 준비가 안 되면 얼굴 다듬기만 빠지고 나머지는 그대로 된다 */
      const F = window.Face, pack = window.FaceModel, model = () => { const s = atob(pack), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a.buffer; };
      const teach = async (k) => { try { return !!(await Promise.race([send(k, { model: model() }), wait(6000)])); } catch (e) { return false; } };
      let ok = w && pack ? await teach(w) : !pack;
      if (!w || !ok) {
        const k = await probe(() => new Worker(URL.createObjectURL(new Blob([(F ? "(" + F.factory.toString() + ")(self);" : "") + "(" + E.factory.toString() + ")(self)"], { type: "text/javascript" })))), good = k && pack ? await teach(k) : false;
        if (k && (good || !w)) { if (w) w.terminate(); w = k; ok = good; } else if (k) k.terminate();
      }
      if (!w && F && pack) try { F.load(model()); ok = true; } catch (e) { ok = false; }
      api.mode = w ? "worker" : "main"; api.faces = !!(ok && pack);
    })();
    return api;
  })();

  /* ---------- 상태 ---------- */
  /* S.cur: 지금 사진 { name, blob, w, h, px, params, ex, file }. file은 다 그린 JPG를 돌려주는 약속 */
  const S = { cur: null, split: 50, done: false };
  let downloads = null, drag = false;
  const busy = (t) => { $("busy").textContent = t; document.body.classList.toggle("working", !!t); };
  let toastT = 0;
  function toast(text) { const t = $("toast"); $("toastText").textContent = text; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 7000); }

  /* ---------- 사진 들이기 ---------- */
  async function decode(blob) {
    try { const b = await createImageBitmap(blob, { imageOrientation: "from-image" }); return { src: b, w: b.width, h: b.height, done: () => b.close() }; } catch (e) { /* 아래 방법으로 한 번 더 */ }
    const url = URL.createObjectURL(blob), im = new Image();
    try { await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = url; }); if (!im.naturalWidth) throw new Error("size"); } catch (e) { URL.revokeObjectURL(url); throw e; }
    return { src: im, w: im.naturalWidth, h: im.naturalHeight, done: () => URL.revokeObjectURL(url) };
  }
  async function addFiles(files) {
    const all = Array.from(files || []), f = all.find((q) => /^image\//.test(q.type) || /\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(q.name));
    if (!f) { if (all.length) toast("사진 파일만 올릴 수 있어요."); return; }
    const old = S.cur, was = { done: S.done, split: S.split }; let p = null; $("toast").hidden = true; busy("사진을 여는 중이에요"); await wait(20);
    try {
      const d = await decode(f); try { p = { name: f.name.replace(/\.[^.]+$/, ""), blob: f, w: d.w, h: d.h, px: pixels(fit(d.src, d.w, d.h, PROXY)) }; } finally { d.done(); }
    } catch (e) {
      if (S.cur === old) busy(old && !was.done ? "살리는 중이에요" : "");
      toast(/hei[cf]/i.test(f.type + f.name) ? "이 브라우저는 HEIC 사진을 열지 못해요. JPG로 바꾸거나 아이폰에서 올려 주세요." : "사진을 열지 못했어요. 파일이 손상되지 않았는지 확인해 주세요."); return;
    }
    /* 원본을 먼저 보여 주고, 다 살리면 비교선이 지나가며 바뀐 모습을 드러낸다 */
    S.cur = p; S.done = false; S.split = 100; put($("before"), copyOf(p.px)); put($("after"), copyOf(p.px)); screen(); layout(); busy("살리는 중이에요");
    if (all.length > 1) toast("한 번에 한 장씩 살려요. 첫 사진부터 살릴게요.");
    try {
      await Calc.ready; const r = await Calc.run({ auto: true, fix: true, img: p.px }); if (S.cur !== p) return;
      p.params = Object.assign({}, D, r.params); p.ex = r.ex; p.diag = r.diag; p.bent = Object.keys(E.GEO).some((k) => p.params[k] !== D[k]);
      const a = await Calc.run({ img: p.px, params: p.params, heals: [], ex: p.ex }), b = p.bent ? await Calc.run({ img: p.px, params: p.params, plain: true }) : null; if (S.cur !== p) return;
      put($("after"), a); if (b) put($("before"), b); S.done = true; busy(""); screen(); layout(); reveal(p);
      p.file = finish(p); p.file.catch(() => {});
    } catch (e) { if (S.cur !== p) return; S.cur = null; busy(""); screen(); toast("사진을 살리지 못했어요. 다시 올려 주세요."); }
  }
  const copyOf = (i) => ({ w: i.w, h: i.h, data: new Uint8ClampedArray(i.data) });
  /* 내려받을 큰 사진을 미리 그려 두고, 화면에 보이는 사진도 더 또렷한 것으로 바꾼다 */
  async function finish(p) {
    let err; for (const edge of [MAXEDGE, 2048]) try { return await big(p, edge); } catch (e) { err = e; } throw err;
  }
  async function big(p, edge) {
    const d = await decode(p.blob), k = Math.sqrt(Math.min(1, MAXPIX / (d.w * d.h))); let src; try { src = fit(d.src, d.w, d.h, Math.min(edge, MAXEDGE, Math.floor(Math.max(d.w, d.h) * k))); } finally { d.done(); }
    const img = pixels(src), sharp = Math.max(src.width, src.height) > PROXY; let b = null;
    if (sharp && S.cur === p) { b = p.bent ? put(newCanvas(4, 4), await Calc.run({ img, params: p.params, plain: true })) : src; b = fit(b, b.width, b.height, SHOW); } src = null;
    const c = put(newCanvas(4, 4), await Calc.run({ img, params: p.params, heals: [], ex: p.ex })), blob = await toBlob(c, 0.94);
    if (b && S.cur === p) { const a = fit(c, c.width, c.height, SHOW); if (a.width === b.width && a.height === b.height) for (const [id, s] of [["before", b], ["after", a]]) { const t = $(id); t.width = s.width; t.height = s.height; t.getContext("2d").drawImage(s, 0, 0); } }
    return blob;
  }

  /* ---------- 화면 ---------- */
  function screen() {
    const has = !!S.cur; $("empty").hidden = has; $("frame").hidden = !has; $("foot").hidden = !has; $("other").hidden = !has; $("get").disabled = !S.done; view();
  }
  function layout() {
    const c = $("after"), st = $("stage"), pad = innerWidth <= 820 ? 0 : 24, W = st.clientWidth - pad * 2, H = st.clientHeight - pad * 2; if (!S.cur || W <= 0 || H <= 0 || !c.width) return;
    const k = Math.min(W / c.width, H / c.height), f = $("frame"); f.style.width = Math.round(c.width * k) + "px"; f.style.height = Math.round(c.height * k) + "px"; view();
  }
  function view() {
    const x = S.done ? S.split : 100; $("before").style.clipPath = `inset(0 ${100 - x}% 0 0)`; $("split").hidden = !S.done; $("split").style.left = x + "%"; $("split").setAttribute("aria-valuenow", Math.round(x));
    $("tagB").hidden = S.done && x <= 14; $("tagA").hidden = !S.done || x >= 86;
  }
  function reveal(p) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { S.split = 50; view(); return; }
    const t0 = performance.now(), tick = (t) => { const k = E.clamp((t - t0) / 1100, 0, 1); if (drag || S.cur !== p) return; S.split = 100 - 50 * (1 - Math.pow(1 - k, 3)); view(); if (k < 1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  /* 비교선은 손잡이를 끌거나 사진 아무 데나 눌러서 옮긴다 */
  const fr = $("frame"), sp = $("split"), move = (e) => { const r = fr.getBoundingClientRect(); S.split = E.clamp((e.clientX - r.left) / r.width * 100, 0, 100); view(); };
  fr.addEventListener("pointerdown", (e) => { if (!S.done || (e.pointerType === "mouse" && e.button)) return; e.preventDefault(); fr.setPointerCapture(e.pointerId); drag = true; move(e); });
  fr.addEventListener("pointermove", (e) => { if (drag) move(e); }); for (const n of ["pointerup", "pointercancel"]) fr.addEventListener(n, () => { drag = false; });
  sp.addEventListener("keydown", (e) => { const d = { ArrowLeft: -4, ArrowRight: 4, Home: -100, End: 100 }[e.key]; if (d) { e.preventDefault(); S.split = E.clamp(S.split + d, 0, 100); view(); } });

  /* ---------- 다운로드 ---------- */
  const fname = (s) => (s.replace(/[\\/·:*?"<>|\u0000-\u001f]/g, "").replace(/\s+/g, "_").slice(0, 60) || "사진");
  const WHY = { too_large: "사진이 너무 커서 바로 저장하지 못했어요. 아래 사진을 길게 누르거나 오른쪽 단추로 눌러 저장해 주세요.", host_unavailable: "지금 쓰는 앱에서는 바로 저장할 수 없어요. 아래 사진을 길게 눌러 저장하거나, 휴대폰 브라우저나 컴퓨터에서 이 페이지를 열어 주세요." }, HAND = "아래 사진을 길게 누르거나 오른쪽 단추로 눌러 저장해 주세요.";
  /* 바로 내려받지 못하는 곳에서는 다 그린 사진을 띄워 손으로 저장하게 한다 */
  function hand(blob, say) { const url = URL.createObjectURL(blob), d = $("dlg"); $("dlgText").textContent = say; $("dlgPic").src = url; if (!d.open) d.showModal(); d.addEventListener("close", () => setTimeout(() => URL.revokeObjectURL(url), 1500), { once: true }); }
  /* 내 컴퓨터에서 열었을 때는 브라우저의 보통 다운로드로 저장한다 */
  function saveLocal(blob, name) { const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); toast("다운로드 폴더에 저장했어요."); }
  async function get() {
    const p = S.cur, b = $("get"); if (!p || !p.file || b.disabled) return; b.disabled = true; b.textContent = "저장할 사진을 준비하는 중이에요"; let blob;
    try { blob = await p.file; } catch (e) { p.file = finish(p); try { blob = await p.file; } catch (e2) { toast("저장할 사진을 만들지 못했어요. 다른 창을 닫고 다시 눌러 주세요."); } }
    if (blob && S.cur === p) {
      if (!downloads) saveLocal(blob, fname(p.name) + "_살림.jpg");
      else try { await downloads.save({ filename: fname(p.name) + "_살림.jpg", data: blob }); toast("사진을 저장했어요."); }
      catch (e) { const c = e && e.code; if (c === "declined") toast("저장을 취소했어요."); else if (c === "rate_limited") toast("잠시 뒤에 다시 눌러 주세요."); else hand(blob, WHY[c] || HAND); }
    }
    b.textContent = "다운로드"; b.disabled = !S.done;
  }

  /* ---------- 단추 ---------- */
  $("get").onclick = get; $("empty").onclick = $("other").onclick = () => $("file").click(); $("dlgClose").onclick = () => $("dlg").close(); $("toastX").onclick = () => { $("toast").hidden = true; };
  $("file").onchange = (e) => { const f = Array.from(e.target.files); e.target.value = ""; addFiles(f); };
  let dn = 0; const hasFile = (e) => e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files"), over = (v) => { $("drop").hidden = !v; if (!v) dn = 0; };
  addEventListener("dragenter", (e) => { if (hasFile(e)) { e.preventDefault(); dn++; over(true); } }); addEventListener("dragover", (e) => { if (hasFile(e)) e.preventDefault(); });
  addEventListener("dragleave", (e) => { if (hasFile(e) && --dn <= 0) over(false); }); addEventListener("drop", (e) => { if (hasFile(e)) { e.preventDefault(); over(false); addFiles(e.dataTransfer.files); } });
  addEventListener("paste", (e) => { const f = Array.from((e.clipboardData && e.clipboardData.files) || []); if (f.length) addFiles(f); });
  new ResizeObserver(layout).observe($("stage")); screen();
  window.PhotoRescue = { state: S, calc: Calc, addFiles };
})();
