// The projection screen (screen.html), for the computer on the HDMI: the current song's lyrics, up to 4 lines a
// slide, white on a dark animated background. It is one more guest on the team channel (live-sync.js guestServe):
// the leader in live mode decides the SONG (state.itemId) and the screen jumps to its first slide; the clicker
// (PageDown / PageUp / arrows) turns slides INSIDE the song. With no leader connected the clicker drives everything.
// Opens without signing in; picks the upcoming meeting from the public schedule (schedule.js), ?d=YYYY-MM-DD pins a date.
// Uses lyricStanzas / chunks / songMeta from chords.js, loadMeetings / upcomingMeetings / meetingKind from schedule.js.

// must stay the same as guestCodeFor() in live-sync.js (the team link's channel name)
const LIVE_SALT = "orhasharon-ws-live:";
// "tpl" = the community's presentation (template.pptx via deck/template.json); the others are lyrics on a moving background
const BGS = [["tpl", "מצגת"], ["night", "שמי לילה"], ["glow", "אור רך"], ["deep", "כחול עמוק"], ["quiet", "שחור שקט"]];

const sb = window.supabase.createClient(SB, KEY, { db: { schema: "or_hasharon_worship" } });
const $ = (id) => document.getElementById(id);
const S = {
  date: null, meeting: null, code: null, ch: null, online: false,
  songs: [], idx: 0, slides: [], slide: 0,
  itemId: null, leader: null, leaderHere: false, seq: -1,
  mode: "lyrics", // lyrics | blank | logo | nobg
  bg: "tpl", size: 1, wake: null, opsTimer: null, ended: false,
  deck: null, deckSlides: [], pos: 0, meetings: [], groupLines: null, meetLines: [],
  sermon: [], // the preacher's PDF, one picture per page (kept on this computer, IndexedDB)
  parashaDeck: [], parashaPath: "", // the week's parasha uploaded in the site as a PowerPoint / PDF (meeting_texts)
  anim: true, // PowerPoint decks with their animations (pptx-live.js); off = still slides, as before
  step: null, // the click inside an animated slide to show next: null = from the start, "end" = all of it, n = after n clicks
  week: {},   // this week's words: opening verse, parasha + reading, prayer requests (this computer only)
};

// ---------- control & viewers ----------
// screen.html controls; screenread.html (window.SCREEN_READONLY) only watches: no keys, no clicks, no toolbar — it shows
// whatever slide the controlling screen shows, sent over the realtime channel "ws-screen-view-<date code>".
const READONLY = !!window.SCREEN_READONLY;
// Every device opens on the presentation. A moving background is a choice for this tab only (it survives a reload):
// kept per device, a phone that once tried "שמי לילה" went on showing other colours than the projecting computer.
// A viewer keeps nothing of its own: all of it comes from the controlling screen.
if (!READONLY) try { S.bg = sessionStorage.getItem("ws-screen-bg") || "tpl"; S.size = Number(localStorage.getItem("ws-screen-size")) || 1; S.anim = localStorage.getItem("ws-screen-anim") !== "0"; } catch {}
try { localStorage.removeItem("ws-screen-bg"); } catch {}
// a slide's identity, the same on every computer that loaded the same meeting (the position alone could differ)
const slideSig = (d) => d ? [d.key, d.song?.id ?? "", d.page ?? "", d.doc ?? "", (d.lines || []).join("|").slice(0, 60), d.ref ?? ""].join("~") : "";
function viewState() {
  return { bg: S.bg, mode: S.mode, pos: S.pos, sig: slideSig(S.deckSlides[S.pos]), idx: S.idx, slide: S.slide, songId: S.songs[S.idx]?.id ?? null, size: S.size, anim: S.anim, step: PptxLive.step(), ts: Date.now() };
}
function sendView() {
  if (READONLY || !S.viewCh || !S.viewOnline) return;
  S.viewCh.send({ type: "broadcast", event: "view", payload: viewState() });
}
function applyView(v) {
  if (!READONLY || !v || !(v.ts > (S.viewTs || 0))) return;
  const news = v !== S.lastView; // the same message put on again (reapplyView) must not replay a click
  S.viewTs = v.ts; S.lastView = v;
  if (v.anim !== undefined) S.anim = v.anim;
  if (v.bg && v.bg !== S.bg) S.bg = v.bg;
  if (v.size) S.size = v.size;
  S.mode = v.mode || "lyrics";
  if (tplMode()) {
    // the same slide can appear twice (the Supper picture before and after the verses): take the one nearest the
    // controller's position; not found here at all (e.g. a file only on that computer) — the same position
    let k = -1;
    S.deckSlides.forEach((d, i) => { if (slideSig(d) === v.sig && (k < 0 || Math.abs(i - v.pos) < Math.abs(k - v.pos))) k = i; });
    if (k < 0) k = Math.max(0, Math.min(v.pos || 0, S.deckSlides.length - 1));
    if (news || k !== S.pos) S.step = v.step ?? null;
    S.pos = k;
  } else {
    const j = S.songs.findIndex((s) => s.id === v.songId);
    S.idx = j >= 0 ? j : Math.max(0, Math.min(v.idx || 0, S.songs.length - 1));
    build(); S.slide = Math.max(0, Math.min(v.slide || 0, S.slides.length - 1));
  }
  show();
}
function joinView() {
  S.viewCh = sb.channel("ws-screen-view-" + S.code, { config: { broadcast: { self: false } } });
  if (READONLY) S.viewCh.on("broadcast", { event: "view" }, ({ payload }) => applyView(payload));
  else S.viewCh.on("broadcast", { event: "need" }, () => sendView()); // a viewer that just opened asks where we are
  S.viewCh.subscribe((status) => {
    S.viewOnline = status === "SUBSCRIBED";
    if (S.viewOnline) { if (READONLY) S.viewCh.send({ type: "broadcast", event: "need", payload: {} }); else sendView(); }
  });
}
// ---------- turning the slides from a phone: the permission "שקופיות" (slides.sql) ----------
// A signed-in person who has it gets "הקודם" / "הבא" on screenread.html. They go to the projecting computer over a
// private channel: anyone may listen, only this permission may send, and the database checks it, not this page.
const turn = { on: false, may: false, wait: null, seen: new Set() };
async function joinTurn() {
  if (READONLY) {
    try {
      const { data: ses } = await sb.auth.getSession();
      if (!ses?.session) return;
      const [{ data: adm }, { data: roles }] = await Promise.all([sb.rpc("is_admin"), sb.rpc("my_editor_roles")]);
      turn.may = !!adm || (roles || []).includes("slides");
    } catch {}
    if (!turn.may) return;
    renderTurn();
    S.viewCh.on("broadcast", { event: "turned" }, () => { clearTimeout(turn.wait); turn.wait = null; });
  }
  try { await sb.realtime.setAuth(); } catch {}
  turn.ch = sb.channel("ws-slides-" + S.code, { config: { private: true, broadcast: { self: false } } });
  if (!READONLY) turn.ch.on("broadcast", { event: "turn" }, ({ payload: p }) => {
    if (!p?.id || turn.seen.has(p.id)) return;
    turn.seen.add(p.id);
    if (p.op === "next") next(); else if (p.op === "prev") prev(); else return;
    S.viewCh?.send({ type: "broadcast", event: "turned", payload: { id: p.id } });
  });
  turn.ch.subscribe((status) => { turn.on = status === "SUBSCRIBED"; if (READONLY) renderTurn(); });
}
function sendTurn(op) {
  if (!turn.may) return;
  if (!turn.on) return flash("אין חיבור כרגע. מנסים שוב…");
  turn.ch.send({ type: "broadcast", event: "turn", payload: { op, id: crypto.randomUUID() } });
  if (!turn.wait) turn.wait = setTimeout(() => { turn.wait = null; flash("מסך ההקרנה לא מגיב. צריך לוודא שהוא פתוח על האסיפה הזאת"); }, 3000);
}
function renderTurn() {
  let bar = document.getElementById("turn");
  if (!bar) {
    bar = document.createElement("div"); bar.id = "turn"; bar.className = "turn"; bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "העברת שקופיות");
    bar.innerHTML = `<button data-turn="prev"><span aria-hidden="true">→</span> הקודם</button><button data-turn="next">הבא <span aria-hidden="true">←</span></button>`;
    bar.addEventListener("click", (e) => { const b = e.target.closest("[data-turn]"); if (b) sendTurn(b.dataset.turn); });
    document.body.append(bar); document.body.classList.add("turns");
  }
  bar.classList.toggle("off", !turn.on);
}

// a viewer that loaded its data after the last message: put it where the controller is
const reapplyView = () => { if (READONLY && S.lastView) { const v = S.lastView; S.viewTs = 0; applyView(v); } };

// ---------- which meeting ----------
async function pickMeeting() {
  const q = new URLSearchParams(location.search).get("d");
  if (q && /^\d{4}-\d{2}-\d{2}$/.test(q)) { S.date = q; }
  try {
    const meetings = await loadMeetings();
    S.meetings = meetings;
    const today = isoToday();
    if (!S.date) {
      try { const c = JSON.parse(localStorage.getItem("ws-screen-date") || "null"); if (c?.on === today && meetings.some((m) => m.iso === c.date)) S.date = c.date; } catch {}
    }
    S.meeting = (S.date ? meetings.find((m) => m.iso === S.date) : meetings.find((m) => m.iso === today) || upcomingMeetings(meetings)[0]) || null;
    if (!S.date && S.meeting) S.date = S.meeting.iso;
  } catch {}
  if (!S.date) return false;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(LIVE_SALT + S.date));
  S.code = [...new Uint8Array(buf)].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("");
  return true;
}

function isoToday() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
// the operator picks another meeting (kept for today on this computer) → reload on that date
function chooseMeeting(iso) {
  try { localStorage.setItem("ws-screen-date", JSON.stringify({ date: iso, on: isoToday() })); } catch {}
  const u = new URL(location.href); u.searchParams.delete("d"); location.href = u.toString();
}
function meetingOptions() {
  const list = upcomingMeetings(S.meetings).slice(0, 6);
  if (S.meeting && !list.some((m) => m.iso === S.meeting.iso)) list.unshift(S.meeting);
  return list;
}

// ---------- slides ----------
function slidesFor(song) {
  if (!song) return [];
  const meta = songMeta(song.content || "");
  if ((meta.screen || "").toLowerCase() === "quiet") return [{ title: showTitle(song.title), quiet: true }];
  const out = [];
  for (const st of slideStanzas(song.content || "", song.title)) for (const lines of chunks(st.lines, 4)) out.push({ lines });
  return out.length ? out : [{ title: showTitle(song.title) }];
}
function build() {
  S.idx = Math.max(0, Math.min(S.idx, S.songs.length - 1));
  S.slides = slidesFor(S.songs[S.idx]);
  S.slide = Math.max(0, Math.min(S.slide, S.slides.length - 1));
}

// ---------- the presentation (template mode) ----------
// Same running order as the PowerPoint download (deckPlan, deck.js); every slide drawn from deck/template.json.
const tplMode = () => S.bg === "tpl" && !!S.deck;
function buildDeck() {
  const keep = S.deckSlides[S.pos];
  S.deckSlides = [];
  for (const e of deckPlan(S.songs, (x) => x.content)) {
    if (e.sermon) { S.sermon.forEach((src, page) => { if (!S.sermonSkip?.has(page)) S.deckSlides.push({ key: src === "pptx" ? "pptx" : "pdf", src, page }); }); continue; }
    // the week's parasha uploaded as a presentation: its own slides, as they are, instead of the parasha + reading slides
    if (e.weekly === "parasha" && S.parashaDeck.length) { S.parashaDeck.forEach((src, page) => S.deckSlides.push({ key: src === "pptx" ? "pptx" : "pdf", src, page, doc: "parasha" })); continue; }
    if (e.weekly === "reading" && S.parashaDeck.length) continue;
    if (e.weekly) { S.deckSlides.push(...weeklySlides(e.weekly)); continue; }
    // the Supper verse typed in the site: on the reading slide (just the verses, the source small at the top, no picture)
    if (e.tpl === "communion_verse" && S.dbCommunion) { const sup = supperSlides(S.dbCommunion.verse, S.dbCommunion.ref); sup.pages.forEach((lines) => S.deckSlides.push({ key: "reading", lines: [lines.join(" ")], ref: sup.ref, supper: sup.size })); continue; }
    if (e.tpl === "sermon_title" && S.sermon.length && S.sermonHasTitle) continue; // the speaker's deck has its own
    if (!e.song) { S.deckSlides.push({ key: e.tpl, song: e.item || null }); continue; }
    const parts = slideStanzas(e.song.content || "", e.song.title).flatMap((st) => chunks(st.lines, 4));
    (parts.length ? parts : [[]]).forEach((lines, k) => S.deckSlides.push({ key: "song", song: e.song, lines, first: k === 0 }));
  }
  // stay on the same slide when the set is refreshed
  let k = -1;
  if (keep) {
    const same = (d) => d.key === keep.key && d.song?.id === keep.song?.id && d.page === keep.page && (d.lines || []).join() === (keep.lines || []).join();
    S.deckSlides.forEach((d, i) => { if (same(d) && (k < 0 || Math.abs(i - S.pos) < Math.abs(k - S.pos))) k = i; });
  }
  S.pos = k >= 0 ? k : Math.max(0, Math.min(S.pos, S.deckSlides.length - 1));
}
const deckIndexOf = (id) => S.deckSlides.findIndex((d) => d.song && d.song.id === id);

// ---------- this week's words (typed on this computer; never uploaded) ----------
const WEEK_FIELDS = ["verse", "verseRef", "parasha", "parashaRefs", "readingRef", "reading", "prayers"];
const weekKey = () => "ws-week-" + (S.date || "x");
function loadWeek() { try { S.week = JSON.parse(localStorage.getItem(weekKey()) || "{}"); } catch { S.week = {}; } }
function saveWeek() { try { localStorage.setItem(weekKey(), JSON.stringify(S.week)); } catch {} }
const wk = (f) => (S.week[f] || "").trim();
const linesOf = (t) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// a long reading → slides of about 420 letters, cut between lines, or between sentences inside a long line
function splitReading(text, max = 420) {
  const parts = [];
  for (const line of linesOf(text)) {
    if (line.length <= max) { parts.push(line); continue; }
    let rest = line;
    while (rest.length > max) {
      const cut = Math.max(rest.lastIndexOf(": ", max), rest.lastIndexOf(". ", max), rest.lastIndexOf(", ", max));
      const at = cut > max * 0.5 ? cut + 1 : rest.lastIndexOf(" ", max) || max;
      parts.push(rest.slice(0, at).trim()); rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
  }
  const pages = [];
  let cur = [], len = 0;
  for (const p of parts) {
    if (cur.length && len + p.length > max) { pages.push(cur); cur = []; len = 0; }
    cur.push(p); len += p.length;
  }
  if (cur.length) pages.push(cur);
  return pages;
}
function weeklySlides(kind) {
  if (kind === "verse") return wk("verse") ? [{ key: "verse" }] : [];
  // the parasha's name + references are drawn on the "פרשת השבוע" slide (tplHtml), not a slide of their own (18.12)
  if (kind === "parasha") return [];
  if (kind === "reading") {
    // the site's passages (each with its own source), otherwise the one typed on this computer — drawn like the
    // Supper verse (Uriya, 18.12): the source gold at the top right, the verses big, right-aligned (supperSlides, deck.js)
    const verse = (text, ref) => { const sup = supperSlides(text || "", ref || ""); return (sup.pages.length ? sup.pages : [[]]).map((lines) => ({ key: "reading", lines: lines.length ? [lines.join(" ")] : [], ref: sup.ref, supper: sup.size })); };
    if (S.dbPassages) return S.dbPassages.flatMap((p) => verse(p.text, p.ref));
    return wk("reading") ? verse(wk("reading"), wk("readingRef")) : [];
  }
  if (kind === "prayers") {
    // the site's prayer requests when this computer is signed in to the team site; otherwise the ones typed here
    const lines = S.dbPrayers?.length ? S.dbPrayers : linesOf(wk("prayers")), out = [];
    for (let i = 0; i < lines.length; i += 9) out.push({ key: "prayers", lines: lines.slice(i, i + 9) });
    return out;
  }
  return [];
}

function weekEditor() {
  let d = document.getElementById("week-dialog");
  if (!d) { d = document.createElement("dialog"); d.id = "week-dialog"; d.className = "week-dialog"; document.body.append(d); }
  const v = (f) => esc(S.week[f] || "");
  d.innerHTML = `<form method="dialog" class="week-form">
    <h2>שקופיות השבוע · ${esc(day())}</h2>
    <p class="note">נשמר רק במחשב הזה, לא עולה לאתר. שדה ריק = השקופית לא מוצגת.</p>
    <label>פסוק פתיחה<textarea name="verse" rows="3">${v("verse")}</textarea></label>
    <label>מקור הפסוק<input name="verseRef" value="${v("verseRef")}" placeholder="למשל: יהודה א 24-25"></label>
    <label>פרשת השבוע<input name="parasha" value="${v("parasha")}" placeholder="למשל: פרשת וירא"></label>
    <label>קריאות (שורה לכל אחת)<textarea name="parashaRefs" rows="2" placeholder="תורה, הפטרה, ברית חדשה">${v("parashaRefs")}</textarea></label>
    <label>מקור קטע הקריאה<input name="readingRef" value="${v("readingRef")}" placeholder="למשל: בראשית כ״ב 1-3"></label>
    <label>קטע הקריאה (ארוך מתחלק לבד לכמה שקופיות)<textarea name="reading" rows="6">${v("reading")}</textarea></label>
    <label>בקשות תפילה (שורה לכל בקשה)<textarea name="prayers" rows="6">${v("prayers")}</textarea></label>
    <div class="week-actions"><button value="save" class="primary">שמירה</button><button value="cancel">ביטול</button></div>
  </form>`;
  d.onclose = () => {
    if (d.returnValue !== "save") return;
    const f = d.querySelector("form");
    for (const k of WEEK_FIELDS) S.week[k] = f.elements[k].value;
    saveWeek(); buildDeck(); show(); flash("שקופיות השבוע נשמרו");
  };
  d.returnValue = "";
  d.showModal();
}

// fonts the template names → what the browser has (David is on Windows; David Libre is loaded as its stand-in)
const FONT = (f) => /david/i.test(f) ? '"David", "David Libre", serif' : /times/i.test(f) ? '"Times New Roman", "David Libre", serif'
  : /sbl|frank|narkis|hebrew|ezra|taamey/i.test(f) ? `"${f}", "SBL Hebrew", "Taamey Frank CLM", "Frank Ruehl CLM", "Times New Roman", "David Libre", serif` : 'Arial, "Noto Sans Hebrew", sans-serif';

function tplParas(el, entry) {
  const like = (i, text) => ({ ...(el.paras[i] || el.paras[0]), runs: text ? [{ ...(el.paras[i] || el.paras[0]).style, t: text }] : [] });
  if (entry.key === "communion_verse" && S.dbCommunion && el.paras?.some((p) => p.runs.some((r) => r.t))) {
    const c = S.dbCommunion, last = el.paras.length - 1;
    return [...linesOf(c.verse).map((t) => like(0, t)), ...(c.ref ? [like(last, c.ref)] : [])];
  }
  if (el.role === "verse") return [...linesOf(wk("verse")).map((t) => like(0, t)), ...(wk("verseRef") ? [like(1, wk("verseRef"))] : [])];
  if (el.role === "parasha_name") return [like(0, wk("parasha"))];
  if (el.role === "parasha_refs") return linesOf(wk("parashaRefs")).map((t) => like(0, t));
  if (el.role === "reading_ref") { const p = like(0, entry.ref ?? wk("readingRef")); return [entry.supper ? { ...p, algn: "r", rtl: true, runs: p.runs.map((r) => ({ ...r, sz: 26, b: true, i: false, c: "#d8be83", f: "Arial" })) } : p]; }
  if (el.role === "reading_body") return (entry.lines || []).map((t) => { const p = like(0, t); return entry.supper ? { ...p, algn: "r", runs: p.runs.flatMap((r) => starRuns(r.t).map((x) => ({ ...r, sz: entry.supper, t: x.t, ...(x.b ? { b: true } : {}) }))) } : p; });
  if (el.role === "prayers") return (entry.lines || []).map((t) => { const p = el.paras[0]; return { ...p, runs: prayerRuns(t, { ...p.style, c: "#F5F7FA" }) }; });
  if (el.role === "title" && entry.song) return [{ ...el.paras[0], runs: [{ ...el.paras[0].style, t: showTitle(entry.song.title) }] }];
  if (el.role === "lyrics" && entry.song) {
    // David 54 like the template; a long line wraps rather than shrinking the slide (the PowerPoint's rule, deck.js)
    const { lines: rows, size } = lyricLayout(entry.lines);
    return rows.map((t) => ({ ...el.paras[0], runs: [{ ...el.paras[0].style, sz: size, t }] }));
  }
  if ((el.role === "groups" && S.groupLines?.length) || (el.role === "meetings" && S.meetLines.length)) {
    const lines = el.role === "groups" ? S.groupLines : S.meetLines;
    const first = (p) => (p.runs.find((r) => r.t) || {}).t || "";
    const pick = (t) => el.paras.find((p) => first(p) && (el.role === "groups"
      ? (t && !/[:.]/.test(t) ? !/ימי/.test(first(p)) : /ימי/.test(first(p)))
      : (t.startsWith("	") ? first(p).startsWith("	") : /:$/.test(first(p))))) || el.paras[0];
    return lines.map((t) => { const p = pick(t); return { ...p, runs: t ? [{ ...p.style, t }] : [] }; });
  }
  return el.paras;
}

// Slides with no changing words are shown as PowerPoint's own picture of them (deck/static, exported from
// template.pptx), so soft edges, brush-shaped pictures and fonts look exactly like the community's presentation.
const STATIC = ["welcome", "blank", "communion", "communion_verse", "blessing", "sermon_title", "testimonies", "tithes", "closing", "parasha_title"];
const STATIC_V = 2; // bump after re-exporting deck/static
function preloadStatic() { for (const k of STATIC) { const i = new Image(); i.src = `deck/static/${k}.jpg?v=${STATIC_V}`; } }

// a prayer-request line: "-" at the start = a sub-bullet, *stars* = the orange words (names), like the PowerPoint slide
function prayerRuns(line, style) {
  const sub = /^\s*-/.test(line), text = line.replace(/^\s*-\s*/, "");
  style = { ...style, sz: sub ? 34 : 36, f: "David" }; // like the slide: David 36, sub-bullets 34
  const runs = [{ ...style, t: (sub ? "  • " : "• ") }];
  text.split("*").forEach((t, n) => { if (t) runs.push({ ...style, t, ...(n % 2 ? { c: "#F2AA84" } : {}) }); });
  return runs;
}

function tplHtml(entry) {
  const d = S.deck, slide = d.slides[entry.key];
  const W = Math.min(innerWidth, innerHeight * 16 / 9), H = W * 9 / 16, u = H / 540; // px per pt (a slide is 540pt high)
  // the Lord's Supper verse typed in the site: the slide's own picture without its text, the new verse on top
  const ownVerse = entry.key === "communion_verse" && S.dbCommunion;
  if (entry.key === "parasha_title" && !S.parashaDeck.length && (wk("parasha") || wk("parashaRefs"))) return parashaTitleHtml(W, H, u);
  if (STATIC.includes(entry.key) && !ownVerse) return `<div class="tpl" style="width:${W}px;height:${H}px"><img class="pdf-page" alt="" src="deck/static/${entry.key}.jpg?v=${STATIC_V}"></div>`;
  if (entry.key === "pdf") return `<div class="tpl" style="width:${W}px;height:${H}px"><img class="pdf-page" alt="" src="${entry.src}"></div>`;
  if (entry.key === "pptx") return `<div class="tpl" style="width:${W}px;height:${H}px"><div class="pptx-slot" style="width:${W}px;height:${H}px"></div></div>`;
  if (!slide) return `<div class="tpl" style="width:${W}px;height:${H}px"></div>`;
  const px0 = (b) => `left:${b[0] * W}px;top:${b[1] * H}px;width:${b[2] * W}px;height:${b[3] * H}px`;
  const px = (b) => (entry.supper && b === slide.els.find((e) => e.role === "reading_ref")?.box ? px0([0.3125, 0.02778, 0.64583, 0.07407]) : px0(b));
  let html = "";
  if (ownVerse) html += `<img class="pdf-page" alt="" src="deck/static/communion_verse_bg.jpg?v=${STATIC_V}">`;
  else if (d.bg?.grad) { // DrawingML 0° = left→right; CSS 90deg = left→right
    const g = d.bg.grad;
    html += `<div class="tpl-bg" style="inset:0;width:100%;height:100%;background:linear-gradient(${g.ang + 90}deg,${g.stops.map(([p, c]) => `${c} ${p * 100}%`).join(",")})"></div>`;
  } else if (d.bg) {
    const f = d.bg.fill || {}, l = f.l || 0, t = f.t || 0, r = f.r || 0, b = f.b || 0;
    html += `<img class="tpl-bg" alt="" src="${d.bg.src}" style="left:${l * W}px;top:${t * H}px;width:${(1 - l - r) * W}px;height:${(1 - t - b) * H}px">`;
  }
  for (const el of slide.els) {
    if (!el.box) continue;
    if (ownVerse && el.t !== "text") continue; // the picture is already in the background image
    if (el.t === "rect") { html += `<div class="tpl-el" style="${px(el.box)};background:${el.fill.c};opacity:${el.fill.a}"></div>`; continue; }
    if (el.t === "img") {
      const [cl, ct, cr, cb] = el.crop, iw = el.box[2] * W / (1 - cl - cr), ih = el.box[3] * H / (1 - ct - cb);
      html += `<div class="tpl-el tpl-pic" style="${px(el.box)};opacity:${el.op}"><img alt="" src="${el.src}" style="width:${iw}px;height:${ih}px;left:${-cl * iw}px;top:${-ct * ih}px"></div>`;
      continue;
    }
    const paras = tplParas(el, entry);
    if (!el.role && !paras.some((p) => p.runs.some((r) => r.t && r.t.trim()))) continue;
    const pad = `padding:${el.ins[1] * H}px ${el.ins[2] * W}px ${el.ins[3] * H}px ${el.ins[0] * W}px`;
    const just = el.anchor === "ctr" ? "center" : el.anchor === "b" ? "flex-end" : "flex-start";
    const body = paras.map((p) => {
      const runs = p.runs.filter((r) => !r.br);
      const text = runs.map((r) => r.t || "").join("");
      const align = { l: "left", r: "right", ctr: "center", just: "justify", dist: "justify" }[p.algn] || (p.rtl ? "right" : "left");
      const inner = runs.length
        ? runs.map((r) => `<span style="font-size:${(r.sz || 18) * u * el.scale}px;${r.c ? `color:${r.c};` : ""}${r.b ? "font-weight:700;" : ""}${r.i ? "font-style:italic;" : ""}font-family:${FONT(r.f || "")}">${esc(r.t || "")}</span>`).join("")
        : `<span style="font-size:${(p.endSz || 18) * u * el.scale}px">&nbsp;</span>`;
      return `<div style="text-align:${align};direction:${p.rtl || /[֐-׿]/.test(text) ? "rtl" : "ltr"};line-height:${p.ln && p.ln !== 1 ? p.ln * 1.15 : "normal"};margin-top:${(p.bef || 0) * u}px">${inner}</div>`;
    }).join("");
    const fitIt = ownVerse || ["verse", "parasha_refs", "reading_body", "prayers", "parasha_name", "reading_ref"].includes(el.role);
    html += `<div class="tpl-el tpl-text"${fitIt ? " data-fit" : ""} style="${px(el.box)};${pad};justify-content:${just}">${body}</div>`;
  }
  return `<div class="tpl" style="width:${W}px;height:${H}px">${html}</div>`;
}

// Uriya's "פרשת השבוע" slide with the week's parasha (18.12) — the same as the PowerPoint (parashaTitlePptx, setlist.js):
// the picture, its title covered by the dark panel's colour and replaced by the parasha's name, the references under
// the line (label gold, the rest white). Boxes in slide fractions, from deck/parasha_title.pptx.
function parashaTitleHtml(W, H, u) {
  const name = wk("parasha"), title = name ? (/^פרשת/.test(name) ? name : "פרשת " + name) : "פרשת השבוע";
  const refs = linesOf(wk("parashaRefs")).map((l) => { const m = l.match(/^([^:]{1,20}:)\s*(.*)$/); return `<div style="margin-bottom:${6 * u}px">${m ? `<b style="color:#d8be83">${esc(m[1])}</b> ${m[2].split(/\s*;\s*/).filter(Boolean).map(esc).join("<br>")}` : esc(l)}</div>`; }).join("");
  const box = (l, t, w, h) => `left:${l * W}px;top:${t * H}px;width:${w * W}px;height:${h * H}px`;
  return `<div class="tpl" style="width:${W}px;height:${H}px"><img class="pdf-page" alt="" src="deck/static/parasha_title.jpg?v=${STATIC_V}">
    <div class="tpl-el" style="${box(0, 0.29, 0.37, 0.24)};background:#0d0d0d"></div>
    <div class="tpl-el tpl-text" data-fit style="${box(0.0598, 0.1626, 0.30, 0.3482)};padding:${0.0067 * H}px ${0.0075 * W}px;justify-content:flex-end">
      <div style="direction:rtl;text-align:left;font:700 ${50 * u}px Arial,'Noto Sans Hebrew',sans-serif;color:#fff;line-height:1.1">${esc(title)}</div></div>
    ${refs ? `<div class="tpl-el tpl-text" data-fit style="${box(0.0598, 0.5701, 0.2916, 0.38)};padding:${0.0067 * H}px ${0.0075 * W}px;justify-content:flex-start">
      <div style="direction:rtl;text-align:left;font:400 ${24 * u}px Arial,'Noto Sans Hebrew',sans-serif;color:#f5f3ee;line-height:1.25">${refs}</div></div>` : ""}</div>`;
}

// text that doesn't fit shrinks (6% a step) until it does — PowerPoint's "shrink text on overflow". The browser
// lacks the template's fonts (Guttman, David), so every text box is checked: it must stay inside its box, and no
// line may run under a picture drawn on top of it (the welcome slide's QR code).
function fitTpl() {
  for (const box of document.querySelectorAll(".tpl-text")) {
    const pics = [];
    for (let n = box.nextElementSibling; n; n = n.nextElementSibling) if (n.classList.contains("tpl-pic")) pics.push(n.getBoundingClientRect());
    const cs = getComputedStyle(box);
    const room = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const over = () => {
      let h = 0;
      for (const c of box.children) h += c.getBoundingClientRect().height + parseFloat(getComputedStyle(c).marginTop || 0);
      if (h > room + 1 || box.scrollWidth > box.clientWidth + 1) return true;
      if (!pics.length) return false;
      const r = document.createRange();
      for (const c of box.children) {
        r.selectNodeContents(c);
        for (const ln of r.getClientRects()) {
          if (ln.width < 2) continue;
          if (pics.some((p) => ln.left < p.right - 1 && ln.right > p.left + 1 && ln.top < p.bottom - 1 && ln.bottom > p.top + 1)) return true;
        }
      }
      return false;
    };
    for (let k = 0; k < 30 && over(); k++) {
      box.querySelectorAll("span").forEach((sp) => { sp.style.fontSize = parseFloat(sp.style.fontSize) * 0.94 + "px"; });
    }
  }
}

// the changing text of the last two slides, like the PowerPoint export
// prayer requests from the site ("האסיפה הקרובה" tab): readable only when this browser is signed in to the team site
async function loadDbPrayers() {
  try {
    const { data, error } = await sb.from("prayer_requests").select("meeting_date, body").lte("meeting_date", S.date).order("meeting_date", { ascending: false }).limit(1);
    if (error || !data?.length) return;
    S.dbPrayers = linesOf(data[0].body || "");
    buildDeck(); show();
  } catch {}
}

// the week's parasha + reading and the Lord's Supper verse, typed in the site (meeting_texts; readable without
// signing in). The site's text wins over what was typed on this computer.
async function loadDbTexts() {
  try {
    const { data, error } = await sb.from("meeting_texts").select("*").lte("meeting_date", S.date).order("meeting_date", { ascending: false }).limit(30);
    if (error || !data?.length) return;
    const own = data.find((r) => r.meeting_date === S.date);
    if (own) {
      if ((own.parasha || "").trim()) S.week.parasha = own.parasha;
      if ((own.parasha_refs || "").trim()) S.week.parashaRefs = own.parasha_refs;
      const ps = passagesOf(own);
      S.dbPassages = ps.length ? ps : null;
    }
    await loadParashaDeck(own?.parasha_file_path || "");
    const c = own && (own.communion_verse || "").trim() ? own : null; // this meeting's own verse only (no carry-over)
    S.dbCommunion = c ? { verse: c.communion_verse, ref: c.communion_ref || "" } : null;
    buildDeck(); show();
  } catch {}
}

async function loadTail() {
  try { S.meetLines = meetingLines(S.date, S.meetings); } catch { S.meetLines = []; }
  try { S.groupLines = await serviceGroupLines(); } catch { S.groupLines = null; }
}

// ---------- drawing ----------
const day = () => (S.date ? S.date.split("-").reverse().slice(0, 2).join("/") : "");
function logoHtml(sub) {
  return `<img class="logo" src="../logo.png" alt=""><div>קהילת אור השרון</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}`;
}

function show() {
  const stage = $("stage"), el = $("slide"), corner = $("corner");
  if (S.date && S.wantPos == null) try { sessionStorage.setItem("ws-screen-pos-" + S.date, S.pos); } catch {}
  if (tplMode() && S.mode !== "logo") {
    stage.className = `stage tplmode${S.mode === "blank" ? " blank" : ""}${S.mode === "nobg" ? " nobg" : ""}`;
    corner.textContent = "";
    const entry = S.deckSlides[S.pos];
    const cur = entry?.song;
    if (cur) { const k = S.songs.findIndex((x) => x.id === cur.id); if (k >= 0) S.idx = k; }
    // a PowerPoint slide with its animations has a layer of its own above the slide, never rebuilt while it is showing
    const step = S.step; S.step = null;
    if (entry?.key === "pptx" && S.anim && PptxLive.show(entry.doc || "sermon", entry.page, step)) { el.classList.add("out"); sendView(); renderOps(); return; }
    PptxLive.hide();
    el.classList.add("out");
    sendView();
    setTimeout(() => { if (S.deckSlides[S.pos] !== entry) return; el.classList.remove("title"); el.style.removeProperty("--size"); el.innerHTML = entry ? tplHtml(entry) : ""; fitTpl(); document.fonts?.ready.then(fitTpl); setTimeout(fitTpl, 700); /* again once the fonts have loaded: a late font makes the text bigger */ if (entry?.key === "pptx") renderPptxSlide(entry.page, entry.doc || "sermon"); el.classList.remove("out"); }, el.innerHTML ? 180 : 0);
    renderOps();
    return;
  }
  PptxLive.hide(S.mode === "logo"); // the logo is a pause: the slide comes back where it was
  sendView();
  const song = S.songs[S.idx], sl = S.slides[S.slide];
  const quiet = S.mode === "lyrics" && sl?.quiet;
  stage.className = `stage bg-${quiet ? "quiet" : S.bg}${S.mode === "blank" ? " blank" : ""}${S.mode === "nobg" ? " nobg" : ""}`;
  let html = "", title = false, cornerText = "";
  if (S.mode === "logo" || (S.mode !== "blank" && !song)) {
    title = true;
    // "starting soon" only before there is a set; mid-set the logo screen is just the logo
    html = logoHtml(S.ended ? "תודה, ושבת שלום" : !S.date ? "אין מפגש קרוב בלוח" : song ? "" : `ההלל יתחיל בקרוב${S.meeting ? " · " + meetingKind(S.meeting) + " " + day() : ""}`);
  } else if (sl?.title) {
    title = true;
    html = `<div>${esc(sl.title)}</div>`;
  } else if (sl?.lines) {
    html = sl.lines.map((l) => `<div>${esc(l)}</div>`).join("");
    cornerText = S.slide === 0 ? showTitle(song.title) : "";
  }
  el.classList.add("out");
  setTimeout(() => {
    el.classList.toggle("title", title);
    el.innerHTML = html;
    corner.textContent = cornerText;
    fit();
    el.classList.remove("out");
  }, el.innerHTML ? 180 : 0);
  renderOps();
}

// biggest size where the slide fits: at most ~7vw, shrunk until no line overflows the width or 80% of the height
function fit() {
  const el = $("slide");
  let vw = 7 * S.size;
  if (el.classList.contains("title")) vw = 6 * S.size;
  for (let k = 0; k < 40; k++) {
    el.style.setProperty("--size", vw + "vw");
    // the lines' own height (the slide box itself always fills the screen)
    const content = [...el.children].reduce((h, c) => h + c.getBoundingClientRect().height, 0);
    const tooTall = content > el.clientHeight * 0.92;
    const tooWide = [...el.children].some((c) => c.scrollWidth > el.clientWidth + 1);
    if (!tooTall && !tooWide) break;
    vw *= 0.96;
  }
}

// ---------- clicker ----------
function next() {
  if (S.mode !== "lyrics") { S.mode = "lyrics"; return show(); }
  if (tplMode()) { // the presentation: free, like PowerPoint; the animations of a slide first, then the next slide
    if (PptxLive.click()) return sendView();
    if (S.pos < S.deckSlides.length - 1) { S.pos++; show(); }
    return;
  }
  if (S.slide < S.slides.length - 1) S.slide++;
  else if (!S.leaderHere && S.idx < S.songs.length - 1) { S.idx++; S.slide = 0; build(); }
  else return; // the leader changes songs
  show();
}
function prev() {
  if (S.mode !== "lyrics") { S.mode = "lyrics"; return show(); }
  if (tplMode()) {
    if (PptxLive.back()) return sendView();
    if (S.pos > 0) { S.pos--; S.step = "end"; show(); }
    return;
  }
  if (S.slide > 0) S.slide--;
  else if (!S.leaderHere && S.idx > 0) { S.idx--; build(); S.slide = S.slides.length - 1; }
  else return;
  show();
}
// an animation that starts by itself moves the slide on without a click: tell the viewers
let sentStep = null;
setInterval(() => { const k = PptxLive.step(); if (k !== sentStep) { sentStep = k; if (k !== null) sendView(); } }, 400);
// "הנפשות" off: the PowerPoint decks go back to still slides at once
function setAnim(on) { S.anim = on; try { localStorage.setItem("ws-screen-anim", on ? "1" : "0"); } catch {} show(); }
function setMode(m) { S.mode = S.mode === m ? "lyrics" : m; show(); }
function setBg(b) {
  const wasTpl = tplMode();
  S.bg = b; try { sessionStorage.setItem("ws-screen-bg", b); } catch {}
  if (tplMode() && !wasTpl) { buildDeck(); const k = deckIndexOf(S.songs[S.idx]?.id); if (k >= 0) S.pos = Math.min(k + S.slide, S.deckSlides.length - 1); }
  if (wasTpl && !tplMode()) {
    const e = S.deckSlides[S.pos];
    const k = e?.song ? S.songs.findIndex((x) => x.id === e.song.id) : -1;
    if (k >= 0) { S.idx = k; S.slide = S.deckSlides.slice(0, S.pos).filter((d) => d.key === "song" && d.song?.id === e.song.id).length; }
    else S.slide = 0;
    build();
  }
  show();
}
function setSize(d) { S.size = Math.min(1.6, Math.max(0.6, +(S.size + d).toFixed(2))); try { localStorage.setItem("ws-screen-size", S.size); } catch {} fit(); renderOps(); }
function fullscreen() { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else document.documentElement.requestFullscreen?.().catch(() => {}); }

document.addEventListener("keydown", (e) => {
  if (READONLY) { // a viewer only goes full screen; with "שקופיות" the keys (and a clicker) turn the slides too
    if (e.key === "f" || e.key === "F" || e.key === "כ") fullscreen();
    else if (turn.may && ["PageDown", "ArrowDown", "ArrowRight"].includes(e.key)) { e.preventDefault(); sendTurn("next"); }
    else if (turn.may && ["PageUp", "ArrowUp", "ArrowLeft"].includes(e.key)) { e.preventDefault(); sendTurn("prev"); }
    return;
  }
  if (e.target.closest?.("select, input, textarea, dialog")) return;
  const k = e.key;
  if (k === "F5") { e.preventDefault(); S.mode = "lyrics"; show(); return; }
  if (["PageDown", "ArrowDown", "ArrowRight", " ", "Enter"].includes(k)) { e.preventDefault(); next(); }
  else if (["PageUp", "ArrowUp", "ArrowLeft", "Backspace"].includes(k)) { e.preventDefault(); prev(); }
  else if (k === "b" || k === "B" || k === "." || k === "נ") setMode("blank");
  else if (k === "l" || k === "L" || k === "ך") setMode("logo");
  else if (k === "h" || k === "H" || k === "י") setMode("nobg");
  else if (k === "Escape") { S.mode = "lyrics"; show(); }
  else if (k === "f" || k === "F" || k === "כ") fullscreen();
  else if (k === "+" || k === "=") setSize(0.08);
  else if (k === "-") setSize(-0.08);
  else if (/^[1-4]$/.test(k)) setBg(BGS[Number(k) - 1][0]);
});
// no clicker: tap the left half for next, the right half for previous (Hebrew reads right to left)
$("stage").addEventListener("click", (e) => { if (READONLY) return; if (e.clientX < innerWidth / 2) next(); else prev(); });

// ---------- the sermon: the preacher's PDF, shown right after the "דרשה" slide ----------
// Saved as PDF from PowerPoint ("שמירה בשם → PDF"). Each page becomes a picture once; the file is kept in this
// computer's IndexedDB for this meeting, so a refresh doesn't lose it. Two ways in: the speaker uploads it with their
// personal link (sermon.html → Storage, sermon.sql) and this screen pulls it by itself (remoteSermon, every 2 minutes),
// or the operator drops / picks a file here. The newest wins; a file loaded here is never uploaded.
const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve();
  return new Promise((ok, bad) => {
    const sc = document.createElement("script"); sc.src = PDFJS + "pdf.min.js";
    sc.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; ok(); };
    sc.onerror = bad; document.head.append(sc);
  });
}
function idb() {
  return new Promise((ok, bad) => { const r = indexedDB.open("ws-screen", 1); r.onupgradeneeded = () => r.result.createObjectStore("files"); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
}
async function idbDo(mode, fn) { const db = await idb(); return new Promise((ok, bad) => { const tx = db.transaction("files", mode); const req = fn(tx.objectStore("files")); tx.oncomplete = () => ok(req?.result); tx.onerror = () => bad(tx.error); }); }
const sermonKey = () => "sermon-" + (S.date || "x");

async function pdfToPages(buf) {
  await loadPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise, pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i), v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(3, 1920 / v1.width) });
    const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    pages.push(c.toDataURL("image/jpeg", 0.9));
  }
  return pages;
}
// a PowerPoint sermon, still: drawn slide by slide by pptx-preview. With its animations: pptx-live.js (this one is what
// shows until that is ready, when it fails, and when "הנפשות" is off).
// S.sermon gets one "pptx" mark per slide; tplHtml leaves a slot that renderPptxSlide fills.
const PPTX_JS = "https://cdn.jsdelivr.net/npm/pptx-preview@1.0.7/dist/pptx-preview.umd.js";
const isPptxName = (n) => /\.pptx$/i.test(n || "");
function loadPptxJs() {
  if (window.pptxPreview) return Promise.resolve();
  return new Promise((ok, bad) => { const sc = document.createElement("script"); sc.src = PPTX_JS; sc.onload = ok; sc.onerror = bad; document.head.append(sc); });
}
// one previewer per uploaded PowerPoint: "sermon" (the message) and "parasha" (the week's parasha deck)
const PPTS = {};
const pptOf = (doc) => (PPTS[doc] ||= { buf: null, pv: null, host: null, w: 0, h: 0 });
async function pptxPreviewer(W, H, doc = "sermon") {
  await loadPptxJs();
  const P = pptOf(doc);
  if (P.pv && P.w === Math.round(W) && P.h === Math.round(H)) return P.pv;
  try { P.pv?.destroy(); } catch {}
  P.host = document.createElement("div"); P.host.className = "pptx-host";
  P.w = Math.round(W); P.h = Math.round(H);
  P.pv = pptxPreview.init(P.host, { width: P.w, height: P.h, mode: "slide" });
  await P.pv.load(P.buf.slice(0));
  return P.pv;
}
async function pptxToPages(buf, doc = "sermon") {
  const P = pptOf(doc);
  try { P.pv?.destroy(); } catch {}
  P.buf = buf.slice(0); P.pv = null;
  // the same deck with its animations, read next to the still one; the screen moves to it when it is ready
  const live = PptxLive.open(doc, P.buf.slice(0));
  live.then((ok) => { const e = S.deckSlides[S.pos]; if (ok) renderOps(); if (ok && e?.key === "pptx" && (e.doc || "sermon") === doc) { if (READONLY && S.lastView) S.step = S.lastView.step ?? null; show(); } });
  let n = 0;
  try { n = (await pptxPreviewer(1280, 720, doc)).slideCount; } catch (err) { console.error(err); }
  if (!n && await live) n = PptxLive.count(doc); // a deck only the animated one can read
  if (!n) throw new Error("pptx: no slides");
  return Array.from({ length: n }, () => "pptx");
}
async function renderPptxSlide(page, doc = "sermon") {
  const slot = document.querySelector("#slide .pptx-slot");
  if (!slot || !pptOf(doc).buf) return;
  try {
    const pv = await pptxPreviewer(slot.clientWidth, slot.clientHeight, doc);
    if (!slot.isConnected) return;
    slot.append(pptOf(doc).host);
    pv.renderSingleSlide(page);
  } catch (err) { console.error(err); slot.textContent = "לא הצלחתי להציג את השקופית"; }
}
// (also notes whether the speaker's deck opens with its own "דרשה" slide: then the template's one is left out, as in
// the PowerPoint download)
const sermonPages = async (buf, name) => {
  S.sermonHasTitle = isPptxName(name) && window.JSZip ? await firstSlideIs(buf.slice(0), /^דרשה$/).catch(() => false) : false;
  S.sermonSkip = isPptxName(name) && window.JSZip ? await emptySlideIndexes(buf.slice(0)).catch(() => new Set()) : new Set(); // empty slides left out
  return isPptxName(name) ? pptxToPages(buf, "sermon") : pdfToPages(buf);
};

async function setSermon(file) {
  if (!file || !(isPptxName(file.name) || /pdf$/i.test(file.type || file.name))) { flash("צריך קובץ PowerPoint (‎.pptx) או PDF"); return; }
  flash("טוען את הדרשה…");
  try {
    const buf = await file.arrayBuffer();
    S.sermon = await sermonPages(buf.slice(0), file.name);
    try { await idbDo("readwrite", (st) => st.put({ name: file.name, buf, src: "local", at: new Date().toISOString() }, sermonKey())); } catch {}
    S.sermonSrc = "local";
    const before = S.deckSlides[S.pos];
    buildDeck();
    flash(`הדרשה נטענה · ${S.sermon.length} שקופיות`);
    if (!before) S.pos = 0;
    show();
  } catch (err) { console.error(err); flash("לא הצלחתי לקרוא את הקובץ"); }
}
async function restoreSermon() {
  try {
    const rec = await idbDo("readonly", (st) => st.get(sermonKey()));
    if (rec?.buf) { S.sermon = await sermonPages(rec.buf, rec.name); S.sermonName = rec.name; S.sermonSrc = rec.src || "local"; buildDeck(); show(); }
  } catch {}
}
async function clearSermon() {
  S.sermon = []; S.sermonName = ""; S.sermonSrc = "";
  PptxLive.close("sermon");
  // remember which upload was taken off, so the same file isn't pulled back in 2 minutes (a newer upload still is)
  try { await idbDo("readwrite", (st) => st.put({ cleared: true, uploaded_at: S.sermonRemoteAt || null }, sermonKey())); } catch {}
  buildDeck(); show();
}

// the speaker's upload (sermon.html): ask the server for this meeting's file; take it if it is newer than what's here
async function remoteSermon() {
  if (!S.code || remoteSermon.busy) return;
  remoteSermon.busy = true;
  try {
    const { data, error } = await sb.rpc("sermon_for", { c: S.code });
    let r = !error && data?.[0];
    if (!r?.path) { // sermon_for knows only yesterday and on; a past meeting (the archive): read as whoever is signed in on this computer
      const { data: past } = await sb.from("sermon_links").select("file_path, file_name, uploaded_at").eq("meeting_date", S.date).limit(1);
      if (past?.[0]?.file_path) r = { path: past[0].file_path, file_name: past[0].file_name, uploaded_at: past[0].uploaded_at };
    }
    if (!r?.path) return; // nothing uploaded (or sermon.sql hasn't run yet)
    S.sermonRemoteAt = r.uploaded_at;
    let rec = null;
    try { rec = await idbDo("readonly", (st) => st.get(sermonKey())); } catch {}
    if (rec?.uploaded_at === r.uploaded_at && (rec.src === "remote" || rec.cleared)) return; // already have it / taken off
    if (rec?.src === "local" && rec.at && new Date(rec.at) >= new Date(r.uploaded_at)) return; // a newer file loaded here
    const url = sb.storage.from("sermons").getPublicUrl(r.path).data.publicUrl;
    const res = await fetch(url);
    if (!res.ok) return;
    const buf = await res.arrayBuffer();
    const pages = await sermonPages(buf.slice(0), r.path);
    S.sermon = pages; S.sermonName = r.file_name; S.sermonSrc = "remote";
    try { await idbDo("readwrite", (st) => st.put({ name: r.file_name, buf, src: "remote", uploaded_at: r.uploaded_at }, sermonKey())); } catch {}
    const before = S.deckSlides[S.pos];
    buildDeck();
    if (!before) S.pos = 0;
    show();
    flash(`המסר מהדובר/ת נטען · ${pages.length} שקופיות`);
  } catch (err) { console.error(err); }
  finally { remoteSermon.busy = false; }
}
setInterval(remoteSermon, 120000);

// the week's parasha uploaded in the site (presentation tab → meeting_texts.parasha_file_path, file in the sermons
// bucket): drawn as it is, in place of the parasha + reading slides. Checked again every 2 minutes.
async function loadParashaDeck(path) {
  if (path === S.parashaPath) return false;
  try {
    let pages = [];
    if (path) {
      const res = await fetch(sb.storage.from("sermons").getPublicUrl(path).data.publicUrl);
      if (!res.ok) return false;
      const buf = await res.arrayBuffer();
      pages = isPptxName(path) ? await pptxToPages(buf, "parasha") : await pdfToPages(buf);
    }
    S.parashaDeck = pages; S.parashaPath = path;
    return true;
  } catch (err) { console.error(err); return false; }
}
async function remoteParasha() {
  if (!S.date || remoteParasha.busy) return;
  remoteParasha.busy = true;
  try {
    const { data, error } = await sb.from("meeting_texts").select("parasha_file_path").eq("meeting_date", S.date).limit(1);
    if (error) return; // parasha_deck.sql hasn't run yet
    if (await loadParashaDeck(data?.[0]?.parasha_file_path || "")) { buildDeck(); show(); flash(S.parashaDeck.length ? `מצגת הפרשה נטענה · ${S.parashaDeck.length} שקופיות` : "מצגת הפרשה הוסרה"); }
  } finally { remoteParasha.busy = false; }
}
setInterval(remoteParasha, 120000);
function pickSermon() {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = "application/pdf,.pdf,.pptx";
  inp.onchange = () => setSermon(inp.files[0]); inp.click();
}
// drag a PDF onto the screen
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) setSermon(f); });

// a short message at the top for the operator
function flash(text) {
  let f = document.getElementById("flash");
  if (!f) { f = document.createElement("div"); f.id = "flash"; f.className = "flash"; document.body.append(f); }
  f.textContent = text; f.classList.add("on");
  clearTimeout(flash.t); flash.t = setTimeout(() => f.classList.remove("on"), 3500);
}

// ---------- operator bar (appears on mouse / touch, hides after 3 seconds) ----------
function renderOps() {
  const ops = $("ops");
  if (READONLY) { ops.innerHTML = ""; ops.hidden = true; return; } // a viewer has no controls
  const who = S.leaderHere && S.leader ? `👑 ${esc(S.leader.name || "")} מוביל/ה` : S.songs.length ? "אין מוביל/ה מחובר/ת · הלחצן שולט" : "ממתינים למוביל/ה";
  const src = S.leaderHere ? "" : S.setSource === "db" ? ` · ${S.songs.length} שירים מהסשן` : S.songs.length ? "" :
    ` · <a class="ops-link" href="./" target="_blank">כדי לראות את השירים לפני השידור בלייב — להתחבר לאתר פעם אחת במחשב הזה</a>`;
  ops.innerHTML = `
    <span class="status${S.songs.length ? "" : " m"}"><span class="dot${S.online ? " on" : ""}"></span>${who}${src}</span>
    ${S.meetings.length ? `<select data-op="meeting" aria-label="המפגש">${S.meeting ? "" : `<option value="${S.date}" selected>${day()}</option>`}${meetingOptions().map((m) => `<option value="${m.iso}"${m.iso === S.date ? " selected" : ""}>${esc(meetingKind(m))} ${m.iso.split("-").reverse().slice(0, 2).join("/")}</option>`).join("")}</select>` : S.date ? ` · ${day()}` : ""}
    <span class="sep"></span>
    <span class="grp nav m"><button data-op="prev" title="הקודם (PageUp)">→</button><button data-op="next" title="הבא (PageDown)">←</button></span>
    ${S.songs.length ? `<select class="m" data-op="jump" aria-label="קפיצה לשיר">${S.songs.map((s, i) => `<option value="${i}"${i === S.idx ? " selected" : ""}>${i + 1}. ${esc(listTitle(s.title))}</option>`).join("")}</select>` : ""}
    <span class="sep"></span>
    <span class="grp">${BGS.map(([b, label], i) => `<button data-bg="${b}" class="${S.bg === b ? "on" : ""}" title="${i + 1}">${label}</button>`).join("")}</span>
    <span class="sep"></span>
    <span class="grp">
      <button data-op="blank" class="${S.mode === "blank" ? "on" : ""}" title="B">שחור</button>
      <button data-op="logo" class="${S.mode === "logo" ? "on" : ""}" title="L">לוגו</button>
      <button data-op="nobg" class="${S.mode === "nobg" ? "on" : ""}" title="H">בלי רקע</button>
    </span>
    <span class="grp"><button data-op="smaller" title="−">א−</button><button data-op="bigger" title="+">א+</button></span>
    <span class="sep"></span>
    <button data-op="week" title="פסוק, פרשה, בקשות תפילה">✏️ שקופיות השבוע</button>
    <button data-op="sermon" title="PowerPoint או PDF">📽️ ${S.sermon.length ? `דרשה (${S.sermon.length})${S.sermonSrc === "remote" ? " · מהדובר/ת" : ""}` : "טעינת דרשה"}</button>
    ${S.sermon.length ? `<button data-op="nosermon" title="הסרת הדרשה">✕</button>` : ""}
    ${S.deckSlides.some((d) => d.key === "pptx") ? `<button data-op="anim" class="${S.anim ? "on" : ""}" aria-pressed="${S.anim}" title="ההנפשות של PowerPoint; כבוי = שקופיות עומדות">✨ הנפשות</button>` : ""}
    <button data-op="fs" title="F">⛶ מסך מלא</button>
    <i class="brk"></i><button class="ops-more m" data-op="more" aria-expanded="${ops.classList.contains("open")}">${ops.classList.contains("open") ? "✕ סגירה" : "⚙ עוד"}</button>`; // (phone only)
}
document.getElementById("ops").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  e.stopPropagation();
  if (b.dataset.bg) return setBg(b.dataset.bg);
  const op = b.dataset.op;
  if (op === "more") { $("ops").classList.toggle("open"); renderOps(); return wakeOps(); }
  if (op === "next") next(); else if (op === "prev") prev();
  else if (op === "blank" || op === "logo" || op === "nobg") setMode(op);
  else if (op === "smaller") setSize(-0.08); else if (op === "bigger") setSize(0.08);
  else if (op === "fs") fullscreen();
  else if (op === "anim") setAnim(!S.anim);
  else if (op === "sermon") pickSermon();
  else if (op === "week") weekEditor();
  else if (op === "nosermon") { if (confirm("להסיר את הדרשה מהמסך?")) clearSermon(); }
});
document.getElementById("ops").addEventListener("change", (e) => {
  if (e.target.dataset.op === "meeting") { chooseMeeting(e.target.value); return; }
  if (e.target.dataset.op !== "jump") return;
  S.idx = Number(e.target.value); S.slide = 0; S.mode = "lyrics"; build();
  if (tplMode()) { const j = deckIndexOf(S.songs[S.idx]?.id); if (j >= 0) S.pos = j; }
  show(); e.target.blur();
});
function wakeOps() {
  $("ops").hidden = false; document.body.classList.remove("idle");
  clearTimeout(S.opsTimer);
  // on a touch screen the last tapped place stays "hovered", which kept the bar open for good: only a real mouse holds it
  const open = $("ops").classList.contains("open");
  S.opsTimer = setTimeout(() => {
    if (matchMedia("(hover: hover)").matches && $("ops").matches(":hover")) return;
    $("ops").hidden = true; document.body.classList.add("idle");
    if (open) { $("ops").classList.remove("open"); renderOps(); }
  }, open ? 8000 : 3000);
}
document.addEventListener("mousemove", wakeOps);
document.addEventListener("touchstart", wakeOps, { passive: true });

// ---------- the team channel ----------
const hello = () => S.ch?.send({ type: "broadcast", event: "hello", payload: {} });

function onSongs(list) {
  const sig = (list || []).map((x) => x.id + ":" + (x.content || "").length + ":" + x.title).join("|");
  if (sig === S.songsSig && S.songs.length) return renderOps();
  S.songsSig = sig;
  const curId = S.songs[S.idx]?.id;
  S.songs = list || [];
  const k = S.songs.findIndex((s) => s.id === (S.itemId ?? curId));
  if (k >= 0) S.idx = k;
  build(); buildDeck();
  if (S.itemId != null && tplMode() && S.pos === 0) { const j = deckIndexOf(S.itemId); if (j >= 0) S.pos = j; }
  show();
}
function onState(p) {
  if (READONLY) return; // a viewer follows the controlling screen only
  if (!p?.leader || !(p.leader.ts > 0) || p.leader.ts > Date.now() + 60000) return;
  const lk = (l) => l.id || l.email;
  if (S.leader && (lk(p.leader) !== lk(S.leader) || p.leader.ts !== S.leader.ts)) { if (p.leader.ts < S.leader.ts) return; S.seq = -1; }
  if (p.seq <= S.seq) return;
  S.leader = p.leader; S.seq = p.seq; S.ended = false;
  if (p.itemId !== S.itemId) {
    S.itemId = p.itemId;
    const k = S.songs.findIndex((s) => s.id === p.itemId);
    if (k >= 0) { S.idx = k; S.slide = 0; S.mode = S.mode === "logo" ? "lyrics" : S.mode; build(); }
    const j = deckIndexOf(p.itemId); // the presentation: jump to that song's first slide
    if (j >= 0) S.pos = j;
    show();
  } else renderOps();
}

function join() {
  S.ch = sb.channel("ws-guest-" + S.code, { config: { broadcast: { self: false }, presence: { key: "screen" } } });
  S.ch.on("presence", { event: "sync" }, () => { S.leaderHere = "leader" in S.ch.presenceState(); renderOps(); })
    .on("broadcast", { event: "songs" }, ({ payload }) => onSongs(payload?.songs))
    .on("broadcast", { event: "state" }, ({ payload }) => onState(payload))
    .on("broadcast", { event: "end" }, ({ payload: p }) => {
      if (!S.leader || (p?.id && p.id !== (S.leader.id || S.leader.email))) return;
      S.ended = true; S.mode = "logo"; show();
    })
    .subscribe((status) => {
      S.online = status === "SUBSCRIBED";
      if (S.online) { S.ch.track({ screen: true }); hello(); }
      renderOps();
    });
}

// the set before anyone leads (live_set.sql; until it runs this quietly does nothing)
// The session's songs, before anyone leads:
// 1. a computer that once signed in to the site (WorshipAndSound) keeps that sign-in — then the set is read straight
//    from the database, like the site does (same origin, same Supabase session);
// 2. otherwise live_set.sql's live_set(code), once it runs;
// 3. otherwise the songs arrive when the leader presses ▶ live.
// Re-read every 2 minutes while nobody leads, so edits to the set show up; a leader in live mode overrides it.
async function preload() {
  let rows = null;
  try {
    const { data: ses } = await sb.auth.getSession();
    S.signedIn = !!ses?.session;
    if (S.signedIn) {
      const { data, error } = await sb.from("setlist_items").select("*, songs(*)").eq("meeting_date", S.date).order("position").order("id");
      if (!error && data?.length) rows = data.filter((i) => i.songs).map((i) => ({ id: i.id, title: i.songs.title, key: i.songs.song_key || "", content: i.songs.content || "", notes: i.notes || "" }));
    }
  } catch {}
  let fromDb = !!rows?.length;
  if (!rows?.length) {
    try {
      const { data, error } = await sb.rpc("live_set", { c: S.code });
      if (!error && data) rows = data.map((r) => ({ id: r.id, title: r.title, key: r.song_key || "", content: r.content || "", notes: r.notes || "" }));
    } catch {}
  }
  S.setSource = rows?.length ? (fromDb ? "db" : "rpc") : null;
  if (rows && !S.leaderHere) {
    const sig = rows.map((r) => r.id + ":" + r.title).join("|");
    if (sig !== S.setSig) { S.setSig = sig; onSongs(rows); }
  }
  // #11 back after a reload: the slide we were on (kept per meeting for this browser tab)
  if (S.wantPos != null) { S.pos = Math.max(0, Math.min(S.wantPos, S.deckSlides.length - 1)); S.wantPos = null; show(); }
  renderOps();
}
setInterval(() => { if (S.code && !S.leaderHere) preload(); }, 120000);

async function wakeOn() { try { if ("wakeLock" in navigator && !S.wake) { S.wake = await navigator.wakeLock.request("screen"); S.wake.addEventListener("release", () => { S.wake = null; }); } } catch {} }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { wakeOn(); hello(); } });
window.addEventListener("online", hello);
window.addEventListener("resize", () => (tplMode() ? show() : fit()));

(async () => {
  try { S.deck = await fetch("deck/template.json", { cache: "no-cache" }).then((r) => r.json()); } catch { S.deck = null; }
  buildDeck(); show();
  if (await pickMeeting()) {
    try { const v = sessionStorage.getItem("ws-screen-pos-" + S.date); if (v !== null) S.wantPos = Number(v); } catch {}
    loadWeek(); buildDeck(); show(); join(); joinView(); joinTurn(); preload(); restoreSermon().then(remoteSermon); loadTail().then(() => tplMode() && show()); loadDbPrayers(); loadDbTexts(); preloadStatic(); }
  wakeOn(); show(); if (!READONLY) wakeOps();
  if (READONLY) setInterval(reapplyView, 3000); // data that arrives later (sermon, texts, set) can shift the deck
})();
