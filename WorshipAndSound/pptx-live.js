// PowerPoint animations on the projection screen (screen.js): an uploaded .pptx played in the browser, click by click,
// like PowerPoint's slide show. Uses vendor/pptx/pptx-viewer.js (pptx-vanilla-viewer, Apache-2.0; see its README),
// loaded only when a .pptx is there. Whatever fails here, screen.js goes on with its still pictures (pptx-preview).
//   PptxLive.open(doc, buf)          reads a deck ("sermon" / "parasha"); resolves to true when it is ready
//   PptxLive.show(doc, page, step)   step: null = from the start, "end" = everything already on the slide, n = after n clicks
//   PptxLive.click() / back()        one click inside the slide; false = nothing left, go to the next / previous slide
window.PptxLive = (() => {
  const VIEWER = new URL("vendor/pptx/pptx-viewer.js?v=1", document.currentScript.src).href;
  const DOCS = {}; // doc → { host, v, n }
  let cur = null, layer = null, paused = false;

  function box() {
    if (layer) return layer;
    layer = document.createElement("div");
    layer.id = "pptx-live"; layer.className = "pptx-live"; layer.dir = "ltr"; layer.inert = true; // the clicker is screen.js's job
    document.getElementById("slide").after(layer);
    return layer;
  }

  // the file itself, for what the viewer reads differently from PowerPoint. Returns the bytes + the glow of each line and the soft edge of each picture.
  async function clean(buf) {
    const glows = {}, soft = {};
    if (!window.JSZip) return { bytes: buf, glows, soft };
    const zip = await JSZip.loadAsync(buf.slice(0));
    const read = (p) => zip.file(p)?.async("string") ?? "";
    const target = async (path, kind) => { // the part this one points to (slide → layout → master → theme)
      const rels = await read(path.replace(/([^/]+)$/, "_rels/$1.rels"));
      const tag = (rels.match(/<Relationship\s[^>]*>/g) || []).find((r) => new RegExp(`/relationships/${kind}"`).test(r));
      return tag ? new URL(tag.match(/\sTarget="([^"]+)"/)[1], "http://x/" + path).pathname.slice(1) : "";
    };
    const themes = {};
    const themeOf = async (path) => (themes[path] ||= (async () => {
      const x = await read(path), out = {};
      for (const m of x.matchAll(/<a:(dk1|lt1|dk2|lt2|accent[1-6]|hlink|folHlink)>[^]*?(?:lastClr|srgbClr val)="(\w{6})"/g)) out[m[1]] = m[2];
      return out;
    })());
    const main = await target("ppt/presentation.xml", "theme");
    const done = new Set();
    // a deck joined from several has several colour sets; the viewer knows only the first: write the real colours in
    const colours = (x, look) => x.replace(/<a:schemeClr val="(\w+)"\s*(\/>|>([^]*?)<\/a:schemeClr>)/g, (all, name, _, inner) => {
      const hex = look(name);
      return hex ? `<a:srgbClr val="${hex}">${inner || ""}</a:srgbClr>` : all;
    });
    for (const f of zip.file(/^ppt\/slides\/[^/]+\.xml$/)) {
      const layout = await target(f.name, "slideLayout"), master = layout && await target(layout, "slideMaster"), theme = master && await target(master, "theme");
      const set = theme ? await themeOf(theme) : {}, map = (theme && (await read(master)).match(/<p:clrMap\s[^>]*>/)?.[0]) || "";
      const look = (name) => set[map.match(new RegExp(`\\s${name}="(\\w+)"`))?.[1] || name];
      const x = await f.async("string");
      let y = x.replace(/[\u202A-\u202E]|&#x202[a-e];/gi, "") // "12–17" is marked with invisible direction signs PowerPoint ignores
        .replace(/(<a:bodyPr[^>]*>[^]*?<\/a:bodyPr>)/g, (b) => b.replace(/<a:scene3d>[^]*?<\/a:scene3d>|<a:sp3d[^>]*\/>|<a:sp3d[^>]*>[^]*?<\/a:sp3d>/g, "")) // letters with a slight relief came out as metal
        // a gradient set as the box's default was drawn over the colour the words themselves have
        .replace(/<a:lstStyle>[^]*?<\/a:lstStyle>/g, (l) => l.replace(/<a:gradFill[^>]*>[^]*?<a:gs [^>]*>([^]*?)<\/a:gs>[^]*?<\/a:gradFill>/g, "<a:solidFill>$1</a:solidFill>"))
        .replace(/<a:hlinkClick\s[^>]*>(?:(?!<\/a:hlinkClick>)[^])*?hlinkClr[^>]*val="tx"[^]*?<\/a:hlinkClick>/g, ""); // a link in the colour of its text
      if (theme && main && theme !== main) {
        y = colours(y, look);
        for (const p of [layout, master]) if (!done.has(p)) { done.add(p); zip.file(p, colours(await read(p), look)); }
      }
      if (y !== x) zip.file(f.name, y);
      glows[f.name] = (y.match(/<p:cxnSp>[^]*?<\/p:cxnSp>/g) || []).map((c) => {
        const g = c.match(/<a:glow rad="(\d+)">\s*<a:(\w+)Clr val="(\w+)"/);
        const hex = g && (g[2] === "srgb" ? g[3] : look(g[3]));
        return hex ? { px: g[1] / 9525, hex: "#" + hex } : null; // 9525 = a pixel
      });
      soft[f.name] = (y.match(/<p:pic>[^]*?<\/p:pic>/g) || []).map((c) => (c.match(/<a:softEdge rad="(\d+)"/)?.[1] || 0) / 9525);
    }
    return { bytes: await zip.generateAsync({ type: "arraybuffer" }), glows, soft };
  }

  // things the viewer draws differently from PowerPoint, put right on every slide it builds (before it is painted)
  function fix(root, glows = {}, soft = {}) {
    // a Hebrew paragraph is indented from the right (bullets were pushed off the edge)
    for (const p of root.querySelectorAll(".pptxv-para")) {
      const st = p.style;
      if (st.direction === "rtl" && parseFloat(st.marginLeft) && !parseFloat(st.marginRight)) { st.marginRight = st.marginLeft; st.marginLeft = "0px"; }
    }
    for (const p of root.querySelectorAll(".pptxv-para:not([data-fixed])")) {
      const text = [...p.querySelectorAll("span")].find((e) => e.style.fontSize && !e.classList.contains("pptxv-bullet") && e.textContent.trim());
      if (!text) continue;
      p.dataset.fixed = 1;
      const dot = p.querySelector(":scope > .pptxv-bullet");
      if (dot) {
        // the bullet takes the colour and size of its text, and comes in together with it
        if (!dot.style.color) dot.style.color = text.style.color;
        dot.style.lineHeight = "0"; // its own font must not make the line higher
        if (!dot.style.fontSize) dot.style.fontSize = text.style.fontSize;
        const part = p.querySelector(":scope > [data-anim-id]");
        if (part && dot.nextElementSibling === part) part.prepend(dot);
      }
      // a line is as high as its own words, not as the box's default font
      const letters = {};
      for (const e of p.querySelectorAll("span")) if (e.style.fontSize && !e.firstElementChild && !/super|sub/.test(e.style.verticalAlign)) { const k = e.style.fontSize + "|" + e.style.fontFamily; letters[k] = (letters[k] || 0) + e.textContent.trim().length; }
      const most = Object.entries(letters).sort((a, b) => b[1] - a[1])[0];
      if (most?.[1]) [p.style.fontSize, p.style.fontFamily] = most[0].split("|");
      for (const e of p.querySelectorAll('span[style*="underline"]')) { e.style.textDecorationThickness = "0.055em"; e.style.textUnderlineOffset = "0.12em"; }
    }
    // text that PowerPoint shrank to fit its box: a hair's difference in letter widths must not cost another line
    for (const t of root.querySelectorAll(".pptxv-text:not([data-fit])")) {
      const box = t.parentElement, over = () => [...t.children].reduce((h, e) => h + e.offsetHeight, 0) > box.clientHeight + 4;
      if (!box.clientWidth) continue;
      t.dataset.fit = 1;
      if (t.style.direction !== "rtl" && ![...t.children].some((e) => e.style.direction === "rtl")) continue;
      if (!over()) continue;
      const paras = [...t.children].filter((e) => e.classList.contains("pptxv-para") && e.style.textAlign === "right" && !parseFloat(e.style.marginLeft));
      const h = t.scrollHeight;
      for (const e of paras) e.style.marginLeft = -Math.round(box.clientWidth * 0.012) + "px";
      if (t.scrollHeight >= h) for (const e of paras) e.style.marginLeft = "0px";
    }
    // the glow of a straight line
    for (const c of root.querySelectorAll(".pptxv-connector:not([data-glow])")) {
      c.dataset.glow = 1;
      const m = (c.dataset.elementId || "").match(/^(.+\.xml)-conn-(\d+)$/), g = m && glows[m[1]]?.[m[2]];
      if (g) { const d = `drop-shadow(0 0 ${(g.px * 0.45).toFixed(1)}px ${g.hex})`; c.style.filter = `${d} ${d}`; }
    }
    // a picture with soft edges
    for (const c of root.querySelectorAll(".pptxv-image:not([data-soft])")) {
      c.dataset.soft = 1;
      const m = (c.dataset.elementId || "").match(/^(.+\.xml)-pic-(\d+)$/), px = m && soft[m[1]]?.[m[2]];
      if (!px) continue;
      const fade = (to) => `linear-gradient(to ${to}, transparent, #000 ${px}px, #000 calc(100% - ${px}px), transparent)`;
      c.style.maskImage = `${fade("right")}, ${fade("bottom")}`; c.style.maskComposite = "intersect";
    }
    // a shadow must not cut text that is taller than its box
    for (const f of root.querySelectorAll('filter[id^="shape-fx"]')) {
      if (f.dataset.wide) continue;
      f.dataset.wide = 1;
      f.setAttribute("filterUnits", "objectBoundingBox");
      for (const [k, v] of [["x", "-0.5"], ["y", "-0.5"], ["width", "2"], ["height", "2"]]) f.setAttribute(k, v);
    }
  }

  function close(doc) {
    const D = DOCS[doc];
    if (!D) return;
    delete DOCS[doc];
    D.watch?.disconnect();
    try { D.v?.destroy(); } catch {}
    D.host.remove();
    if (cur === D) cur = null;
  }

  async function open(doc, buf) {
    close(doc);
    const D = DOCS[doc] = { host: document.createElement("div"), v: null, ready: false, page: -1 };
    D.host.className = "pptx-live-doc";
    box().append(D.host);
    try {
      const [{ createPptxViewer }, { bytes, glows, soft }] = await Promise.all([import(VIEWER), clean(buf)]);
      D.glows = glows; D.soft = soft;
      if (DOCS[doc] !== D) return false;
      D.watch = new MutationObserver(() => fix(D.host, D.glows, D.soft));
      D.watch.observe(D.host, { childList: true, subtree: true });
      await new Promise((ok, bad) => {
        const late = setTimeout(() => bad(new Error("pptx: too slow")), 45000);
        D.v = createPptxViewer(D.host, { source: new Uint8Array(bytes), readOnly: true, showToolbar: false, showThumbnails: false, autosave: false,
          onLoad: () => { clearTimeout(late); ok(); }, onError: (e) => { clearTimeout(late); bad(e instanceof Error ? e : new Error(String(e?.message || e))); } });
      });
      await D.v.enterPresentation();
      if (DOCS[doc] !== D) return false;
      return (D.ready = true);
    } catch (err) {
      console.error(err);
      if (DOCS[doc] === D) close(doc);
      return false;
    }
  }

  const play = (D) => D.v.renderer.presentationPlayback;
  const at = (D) => play(D).position().at;
  function seek(D, step) {
    play(D).replayCurrentSlide(document);
    // a second advance while one is still moving finishes it, so this ends at the step with all before it in place
    for (let k = 0; k < 200 && at(D) < step; k++) if (!play(D).advance()) break;
  }

  function show(doc, page, step = null) {
    const D = DOCS[doc];
    if (!D?.ready) return false;
    const fresh = cur !== D || (!layer.classList.contains("on") && !paused);
    paused = false;
    if (cur !== D) { for (const o of Object.values(DOCS)) o.host.classList.toggle("on", o === D); cur = D; }
    layer.classList.add("on");
    if (D.page !== page) {
      D.page = page;
      if (D.v.controls.currentSlide() === page) seek(D, 0); // the first slide shown: already there
      else D.v.controls.goToSlide(page, step === "end");
      if (typeof step === "number" && step > 0) seek(D, step);
      else if (step === "end" && !play(D).isComplete()) seek(D, Infinity);
    } else if (typeof step === "number") {
      const now = at(D);
      if (step === now + 1) { play(D).advance(); if (at(D) === now) play(D).advance(); }
      else if (step !== now) seek(D, step);
    } else if (step === "end") seek(D, Infinity);
    else if (fresh) seek(D, 0); // back from another slide: from the start, like PowerPoint
    return true;
  }
  function hide(pause = false) { paused = pause && (paused || !!showing()); layer?.classList.remove("on"); }
  const showing = () => (cur?.ready && layer.classList.contains("on") ? cur : null);
  function click() { const D = showing(); return !!D && play(D).advance(); }
  function back() {
    const D = showing();
    if (!D || at(D) < 1) return false;
    seek(D, at(D) - 1);
    return true;
  }
  return { open, close, show, hide, click, back, ready: (doc) => !!DOCS[doc]?.ready, count: (doc) => DOCS[doc]?.v.controls.slideCount() ?? 0, step: () => (showing() ? at(cur) : null) };
})();
