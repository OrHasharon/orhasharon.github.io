const PAGE = 24;
const state = { tab: "sermon", query: "", series: null, shown: PAGE };
let data = { videos: [], playlists: [] };
let byId = {};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
function fmtDur(sec) {
  if (!sec) return "";
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}
const yt = (id, size) => `https://i.ytimg.com/vi/${id}/${size}.jpg`;
const thumb = (id) => yt(id, "mqdefault");
// Let the browser pick by display size; v.thumb is the largest size YouTube has for that video.
const WIDTHS = { maxresdefault: 1280, sddefault: 640, hqdefault: 480 };
function imgHtml(id, sizes = "(max-width: 560px) 100vw, 280px") {
  const big = byId[id]?.thumb;
  const srcset = WIDTHS[big] ? ` srcset="${thumb(id)} 320w, ${yt(id, big)} ${WIDTHS[big]}w" sizes="${sizes}"` : "";
  return `<img loading="lazy" alt="" src="${thumb(id)}"${srcset}>`;
}

function cardHtml(v, { badge = false, sizes } = {}) {
  const title = v.type === "hallel" ? `הלל – ${fmtDate(v.date)}` : v.title;
  const meta = [fmtDate(v.date), v.series[0] && `<span class="series">${esc(v.series[0])}</span>`].filter(Boolean).join(" · ");
  return `<button class="card" data-id="${v.id}">
    <div class="thumb">
      ${imgHtml(v.id, sizes)}
      ${badge ? `<span class="badge ${v.type}">${v.type === "hallel" ? "הלל" : "דרשה"}</span>` : ""}
      ${v.duration ? `<span class="dur">${fmtDur(v.duration)}</span>` : ""}
    </div>
    <div class="card-body">
      <p class="title">${esc(title)}</p>
      <div class="meta">${v.type === "hallel" ? "" : meta}</div>
    </div>
  </button>`;
}

function renderLatest() {
  const latestDate = data.videos.find((v) => v.date)?.date;
  if (!latestDate) return;
  const day = data.videos.filter((v) => v.date === latestDate);
  const sermon = day.find((v) => v.type === "sermon");
  const hallel = day.find((v) => v.type === "hallel");
  $("latest").innerHTML = `
    <div class="latest-head"><h2>השבת האחרונה</h2><span>${fmtDate(latestDate)}</span></div>
    <div class="latest-grid">
      ${sermon ? cardHtml(sermon, { badge: true, sizes: "(max-width: 720px) 100vw, 720px" }) : ""}
      ${hallel ? cardHtml(hallel, { badge: true, sizes: "(max-width: 720px) 100vw, 360px" }) : ""}
    </div>`;
}

function matches(v, q) {
  if (!q) return true;
  const hay = `${v.rawTitle} ${v.series.join(" ")} ${fmtDate(v.date)}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function renderChips() {
  const chips = $("chips");
  if (state.tab !== "sermon") { chips.hidden = true; return; }
  chips.hidden = false;
  const all = `<button class="chip" data-series="" aria-pressed="${!state.series}">הכל</button>`;
  chips.innerHTML = all + data.playlists.map((p) =>
    `<button class="chip" data-series="${esc(p.title)}" aria-pressed="${state.series === p.title}">${esc(p.title)}<small>${p.videoIds.length}</small></button>`
  ).join("");
}

function render() {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === state.tab));
  renderChips();
  const grid = $("grid");
  $("status").textContent = "";

  if (state.tab === "series") {
    const list = data.playlists.filter((p) => !state.query || p.title.includes(state.query));
    $("count").textContent = `${list.length} סדרות`;
    grid.innerHTML = list.map((p) => {
      const first = p.videoIds.map((id) => byId[id]).filter(Boolean).sort((a, b) => (a.date || "").localeCompare(b.date || ""))[0];
      return `<button class="card series-card" data-series="${esc(p.title)}">
        <div class="thumb" data-n="${p.videoIds.length}">${imgHtml(p.cover || first?.id || p.videoIds[0], "(max-width: 560px) 100vw, 360px")}</div>
        <div class="card-body"><p class="title">${esc(p.title)}</p>
        <div class="meta">${first ? "מ־" + fmtDate(first.date) : ""}</div></div>
      </button>`;
    }).join("");
    $("more").hidden = true;
    return;
  }

  let list = data.videos.filter((v) => v.type === state.tab && matches(v, state.query));
  if (state.series) {
    list = list.filter((v) => v.series.includes(state.series))
      .sort((a, b) => (a.date || "").localeCompare(b.date || "")); // a series reads best in order
  }
  $("count").textContent = `${list.length} סרטונים`;
  grid.innerHTML = list.slice(0, state.shown).map((v) => cardHtml(v)).join("");
  $("more").hidden = list.length <= state.shown;
  if (!list.length) $("status").textContent = "לא נמצאו סרטונים";
}

function openPlayer(id) {
  const v = byId[id];
  if (!v) return;
  $("frame").src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
  $("player-title").textContent = v.type === "hallel" ? "הלל" : v.title;
  $("player-sub").textContent = [fmtDate(v.date), ...v.series].filter(Boolean).join(" · ");
  $("player-yt").href = `https://www.youtube.com/watch?v=${id}`;
  if (!$("player").open) $("player").showModal();
  history.replaceState(null, "", `#v=${id}`);
  window.ohLogView?.(v); // who opened what, for the admin page (gate.js)
}
function closePlayer() {
  $("frame").src = "about:blank";
  if ($("player").open) $("player").close();
  history.replaceState(null, "", location.pathname + location.search);
}

document.addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (card?.dataset.id) return openPlayer(card.dataset.id);
  const series = e.target.closest("[data-series]");
  if (series) {
    state.tab = "sermon";
    state.series = series.dataset.series || null;
    state.shown = PAGE;
    render();
    if (card) $("chips").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const tab = e.target.closest(".tabs button");
  if (tab) {
    state.tab = tab.dataset.tab;
    state.series = null;
    state.shown = PAGE;
    render();
  }
});
$("more").addEventListener("click", () => { state.shown += PAGE; render(); });
$("search").addEventListener("input", (e) => { state.query = e.target.value.trim(); state.shown = PAGE; render(); });
$("player").addEventListener("close", closePlayer);
$("player").addEventListener("click", (e) => { if (e.target === $("player") || e.target.closest(".close")) closePlayer(); });

fetch("data/videos.json", { cache: "no-cache" })
  .then((r) => r.json())
  .then((d) => {
    data = d;
    byId = Object.fromEntries(d.videos.map((v) => [v.id, v]));
    $("updated").textContent = `עודכן לאחרונה: ${new Date(d.updated).toLocaleDateString("he-IL")}`;
    renderLatest();
    render();
    const m = location.hash.match(/v=([\w-]{11})/);
    if (m) openPlayer(m[1]);
  })
  .catch(() => { $("status").textContent = "שגיאה בטעינת הסרטונים"; });

// ---- meeting schedule (data from schedule.js) ----
let openPanel = /^#guide\b/.test(location.hash) ? "guide" : null; // "schedule" | "duty" | "guide" | null (#guide = the reminder's link)

function renderSchedule(meetings) {
  const upcoming = upcomingMeetings(meetings);
  const el = $("schedule");
  if (!upcoming.length) { el.hidden = true; return; }
  const maps = (place) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
  const place = (m) => m.place ? `<a href="${maps(m.place)}" target="_blank" rel="noopener">${esc(m.place)}</a>` : "מקום יעודכן";
  const short = (m) => m.dateText.slice(0, 5);
  const next = upcoming[0];
  const hasDuty = upcoming.some((m) => m.duty);
  const hasNotes = upcoming.some((m) => m.notes);
  const toggle = (id, label, open) =>
    `<button class="link-btn" data-panel="${id}" aria-expanded="${open}">${open ? "הסתר" : label}</button>`;
  const th = (h) => `<th${h === "שעות" ? ' class="col-times"' : ""}>${h}</th>`;
  const table = (head, rows) => `<div class="duty-table"><table><thead><tr>${head.map(th).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;

  const schedulePanel = openPanel === "schedule" ? table(
    ["תאריך", "מפגש", "מקום", "שעות", ...(hasNotes ? ["הערות"] : [])],
    upcoming.map((m) => `<tr${m === next ? ' class="next"' : ""}><td>יום ${esc(m.day)} ${short(m)}</td><td>${meetingKind(m)}</td><td>${place(m)}</td>
      <td class="col-times">${meetingKind(m) === "אסיפה" ? "התאספות 10:40 · הלל 11:00" : ""}</td>${hasNotes ? `<td>${esc(m.notes)}</td>` : ""}</tr>`).join("")) : "";
  const dutyPanel = openPanel === "duty" ? table(
    ["תאריך", "מפגש", "תורנות"],
    upcoming.map((m) => `<tr class="${m === next ? "next" : ""}${m.duty === "כולם" ? " all" : ""}"><td>${short(m)}</td><td>${meetingKind(m)}</td><td>${esc(m.duty || "טרם שובץ")}${m.swapped ? ` <span class="swap-tag" title="הוחלף באתר">🔁 הוחלף</span>` : ""}</td></tr>`).join("")) + swapHtml(upcoming) : "";

  el.hidden = false;
  el.innerHTML = `
    <div class="sched-row">
      <span class="sched-label">המפגש הבא</span>
      <span class="sched-next"><strong>${meetingKind(next)}</strong> · ${short(next)} · ${place(next)}${next.notes ? ` · ${esc(next.notes)}` : ""}</span>
      ${meetingKind(next) === "אסיפה" ? `<span class="sched-times">${SATURDAY_TIMES}</span>` : ""}
      ${toggle("schedule", "לוח מלא", openPanel === "schedule")}
    </div>
    ${schedulePanel}
    ${hasDuty ? `<div class="sched-row sched-duty">
      <span class="sched-label">תורנות</span>
      <span>${next.duty ? esc(next.duty) : "טרם שובץ"}${next.swapped ? ` <span class="swap-tag">🔁 הוחלף</span>` : ""}</span>
      <span class="sched-links">${toggle("guide", "הנחיות לתורנים", openPanel === "guide")}${toggle("duty", "שיבוץ מלא", openPanel === "duty")}</span>
    </div>
    ${dutyPanel}
    ${openPanel === "guide" ? guideHtml() : ""}` : ""}`;
  el.querySelectorAll("[data-panel]").forEach((b) => b.addEventListener("click", () => {
    openPanel = openPanel === b.dataset.panel ? null : b.dataset.panel;
    renderSchedule(meetings);
  }));
  el.querySelector("[data-swap-open]")?.addEventListener("click", () => { swap.open = !swap.open; swap.result = null; swap.err = ""; renderSchedule(meetings); });
  el.querySelector("[data-swap-send]")?.addEventListener("click", () => swapSend(meetings));
  if (openPanel === "guide" && /^#guide\b/.test(location.hash) && !renderSchedule.scrolled) {
    renderSchedule.scrolled = true;
    setTimeout(() => el.querySelector(".guide")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }
}

// ---- duty swap: someone on duty asks another team (duty.sql → duty_swap_request; approval on duty.html) ----
const swap = { open: false, busy: false, err: "", result: null };
const SWAP_ERR = {
  not_member: "מספר הטלפון שלך לא ברשימת התורנויות. פנו למיכל.",
  not_on_duty: "המספר שלך לא משויך לצוות הזה בתאריך שבחרת. פנו למיכל.",
  bad_team: "בחרו צוות אחר להחלפה.",
  no_phone: "לצוות הזה עוד אין טלפון ברשימה — פנו למיכל.",
  bad_dates: "בחרו שני תאריכים שונים שעוד לא עברו.",
};
function swapHtml(upcoming) {
  const rows = upcoming.flatMap((m) => dutyTeams(m.duty).map((t) => ({ m, t })));
  if (!rows.length) return "";
  const opt = (r) => `<option value="${r.m.iso}|${esc(r.t)}">${r.m.dateText.slice(0, 5)} · ${esc(r.t)}</option>`;
  let body = "";
  if (swap.open) {
    if (window.ohMe && !window.ohMe.phone) body = `<p class="swap-note">כדי לבקש החלפה צריך שמספר הטלפון שלך יהיה רשום באתר. פנו למיכל.</p>`;
    else if (swap.result) {
      const r = swap.result;
      body = `<p class="swap-ok">הבקשה מוכנה ✓ — שלחו אותה בוואטסאפ. כשהצד השני יאשר, השיבוץ באתר יתעדכן לבד.</p>
        <div class="swap-wa">${r.to.map((x) => `<a class="btn wa" target="_blank" rel="noopener" href="https://wa.me/${waIntl(x.phone)}?text=${encodeURIComponent(r.text(x.name))}">שליחה ל${esc(x.name || x.phone)}</a>`).join("")}</div>`;
    } else body = `
      <label>התורנות שלי<select id="swap-from">${rows.map(opt).join("")}</select></label>
      <label>להתחלף עם<select id="swap-to">${rows.map(opt).join("")}</select></label>
      ${swap.err ? `<p class="swap-err" role="alert">${esc(swap.err)}</p>` : ""}
      <button class="btn" data-swap-send ${swap.busy ? "disabled" : ""}>${swap.busy ? "שולח…" : "יצירת בקשה"}</button>`;
  }
  return `<div class="swap">
    <button class="link-btn" data-swap-open aria-expanded="${swap.open}">${swap.open ? "סגירה" : "🔁 לא יכול/ה להגיע? בקשת החלפה"}</button>
    ${swap.open ? `<div class="swap-box">${body}</div>` : ""}
  </div>`;
}
const waIntl = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.startsWith("0") ? "972" + d.slice(1) : d; };
async function swapSend(meetings) {
  const [fIso, fTeam] = (document.getElementById("swap-from")?.value || "").split("|");
  const [tIso, tTeam] = (document.getElementById("swap-to")?.value || "").split("|");
  const fm = meetings.find((m) => m.iso === fIso), tm = meetings.find((m) => m.iso === tIso);
  if (!fm || !tm || fIso === tIso) { swap.err = SWAP_ERR.bad_dates; renderSchedule(meetings); return; }
  swap.busy = true; swap.err = ""; renderSchedule(meetings);
  try {
    const { data: r, error } = await window.ohRpc("duty_swap_ask", { p_from: fIso, p_from_duty: fm.duty, p_to_team: tTeam, p_to: tIso, p_to_duty: tm.duty });
    if (error) throw error;
    if (r.error) swap.err = SWAP_ERR[r.error] || "הבקשה לא נוצרה";
    else {
      const url = location.origin + "/duty.html?s=" + r.token;
      const d = (m) => `${meetingKind(m)} ${m.dateText.slice(0, 5)}`;
      swap.result = { to: r.to || [], text: (name) =>
        `היי${name ? " " + name.split(" ")[0] : ""}, כאן ${r.req_name}. אני לא יכול/ה להגיע לתורנות ב${d(fm)}. אפשר להתחלף? ` +
        `אתם תהיו ב${d(fm)} ואנחנו ב${d(tm)}.
לאישור או לסירוב בלחיצה:
${url}
תודה! 🙏` };
    }
  } catch { swap.err = "בקשת ההחלפה עוד לא פעילה באתר (ממתינה להפעלה). פנו למיכל."; }
  swap.busy = false; renderSchedule(meetings);
}

// ---- the duty team's guidelines: three stages, each a list of points ----
const GUIDE = {
  verse: "״וּבְכֵן אִם תֹּאכְלוּ אוֹ תִשְׁתּוּ, אוֹ כָּל מַה שֶּׁתַּעֲשׂוּ — עֲשׂוּ אֶת הַכֹּל לְמַעַן כְּבוֹד אֱלֹהִים.״",
  ref: "קור״א י׳ 31",
  stages: [
    { id: "a", when: "לפני האסיפה · 10:30", title: "הכנת אולם המפגש", items: [
      "להגיע בזמן: <b>10:30</b>.",
      "להדליק את האורות ולהפעיל את המזגן (בקיץ).",
      "לסדר את הכיסאות לכיוון הקיר ללא חלונות, בחצי עיגול / בסגנון אמפיתיאטרון — <b>לא יותר מ־60 כיסאות</b> (בערך 5 שורות).",
      "לפתוח את המטבח ולהכין מי שתייה: למלא מיכל במים קרים עם קרח, ולמלא מיחם במים ולהרתיח. להעמיד את שני המיכלים במקומם באולם.",
      "לפתוח <b>שולחן אחד בלבד</b> לתה ולקפה (לא לפתוח את שולחנות האוכל).",
      "לעזור למש׳ בביץ׳ בהכנת מה שנדרש עבור סעודת האדון, אם יש צורך.",
      "להדריך את מי שמביאים אוכל/קינוחים להכניס אותם למטבח עד סיום האסיפה, אחרי זמן ההודיות והתפילה.",
    ] },
    { id: "b", when: "בסיום האסיפה", title: "אוכל והתחברות", items: [
      "לעזור בהעמדת השולחנות לאוכל ולכיבוד, ושולחנות לישיבה (עם מפות) + כסאות.",
      "לשים לב שהכול מתנהל בצורה מסודרת.",
      "במידת הצורך, להעיר להורים בכבוד ובעדינות לשים לב לילדיהם.",
      "לא לעזוב לפני שמסיימים את העבודה (השלב הבא).",
    ] },
    { id: "c", when: "בסיום זמן ההתחברות", title: "לפני שעוזבים", items: [
      "להחזיר את כל הציוד (כולל שולחנות וכסאות) למקומו, כפי שהיה לפני תחילת האסיפה.",
      "לשפוך את שאריות המים הקרים ואת המים החמים (<b>בזהירות!</b>) ולהחזיר את המכלים הריקים למקומם במטבח.",
      "לוודא שהמטבח נקי ושלא נשארו בו כלים מלוכלכים.",
      "לוודא שאין אשפה באולם או בסביבת המבנה: מפיות, צלחות/כוסות חד־פעמיות וכל פסולת אחרת.",
      "להחליף שקיות אשפה בכל פחי הזבל ולזרוק את המלאות ל״צפרדע״ בחוץ.",
      "לכבות: אורות, מאווררים, מזגנים.",
      "<b>לפני העזיבה:</b> לוודא שכל הסעיפים בוצעו, ושאולם המפגש <b>נעול</b>.",
    ] },
  ],
};
function guideHtml() {
  const stage = (st, n) => `<section class="guide-stage">
      <header class="guide-head">
        <span class="guide-num">${n + 1}</span>
        <span class="guide-titles"><small>${st.when}</small><strong>${st.title}</strong></span>
      </header>
      <ul class="guide-list">${st.items.map((t) => `<li>${t}</li>`).join("")}</ul>
    </section>`;
  return `<div class="guide">
    <div class="guide-top">
      <h3>הנחיות לצוות תורנות</h3>
      <p class="guide-verse">${GUIDE.verse} <small>(${GUIDE.ref})</small></p>
    </div>
    <div class="guide-stages">${GUIDE.stages.map(stage).join("")}</div>
  </div>`;
}
loadMeetings()
  .then(renderSchedule)
  .catch(() => {}); // the schedule is a bonus; the videos still work without it

// tithes and offerings: copy the account number
$("give-copy").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  try { await navigator.clipboard.writeText("1480072"); b.textContent = "הועתק ✓"; } catch { b.textContent = "לא הועתק"; }
  setTimeout(() => { b.textContent = "העתקה"; }, 2000);
});

// "updated as of": the last successful check of YouTube + the sheet (the schedule itself is read live)
const fmtStamp = (d) => `${fmtDate(d.toLocaleDateString("en-CA"))} בשעה ${d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}`;
fetch("https://api.github.com/repos/OrHasharon/orhasharon.github.io/actions/workflows/update-videos.yml/runs?status=success&per_page=1")
  .then((r) => r.json())
  .then((d) => new Date(d.workflow_runs[0].updated_at))
  .catch(() => fetch("data/videos.json").then((r) => r.json()).then((d) => new Date(d.updated)))
  .then((d) => { $("freshness").textContent = `המידע מעודכן ל־${fmtStamp(d)}`; })
  .catch(() => {});