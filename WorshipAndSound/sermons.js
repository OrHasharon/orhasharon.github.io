// The "דרשות" tab (admins and "דרשות (עריכה)" change it, "דרשות (צפיה)" only reads it: maySermons in ws.js): the sermon of every coming meeting (the speaker's link, upload, take off — one row each, the same actions as in the
// "ארכיון מצגות" and "האסיפה הקרובה" tabs, presentation.js), and below it the past sermons: the video on YouTube and the speaker's file, when there is one.
const SR = { videos: null, series: [], people: [], q: "", shown: 12, draft: {} };
const srFileUrl = (info) => sb.storage.from("sermons").getPublicUrl(info.file_path).data.publicUrl;
const srFile = (info) => `<a href="${esc(srFileUrl(info))}" target="_blank" rel="noopener">${/\.pptx$/i.test(info.file_path) ? "📽️" : "📄"} <bdi>${esc(info.file_name || "קובץ")}</bdi></a>
  <small>· הועלה${info.uploaded_by ? ` ע״י ${esc(whoName(info.uploaded_by))}` : ""}${info.uploaded_at ? ` ${ptWhen(info.uploaded_at)}` : ""}</small>`;

async function srLoad() {
  const [v, se, pe] = await Promise.all([
    fetch("../data/videos.json").then((r) => r.json()).catch(() => ({ videos: [] })),
    sb.from("sermon_series").select("name, open").order("added_at"), sb.rpc("sermon_people"),
    PT.loaded ? null : ptLoad()]);
  SR.series = se.data || []; SR.people = pe.data || [];
  SR.videos = (v.videos || []).filter((x) => x.type === "sermon");
}

function srRow(m) {
  const iso = m.iso, info = PT.info[iso], armed = PT.clearArm?.iso === iso, day = ptDay(iso);
  const accept = `application/pdf,.pdf${PT.prayMissing ? "" : `,${PPTX_TYPE},.pptx`}`;
  const has = !!info?.file_path;
  return `<tr data-sr="${iso}"><td data-l="תאריך"><b>${day}</b></td><td class="sr-wide">${esc(m.day || "")}</td><td data-l="מפגש">${esc(meetingKind(m))}</td><td class="sr-wide">${esc(m.place || "")}</td>
    <td data-l="דובר/ת">${srSpeaker(iso, day)}</td><td data-l="סדרה">${srSeries(iso, day)}</td><td data-l="קטע / נושא">${srTopic(iso, day)}</td>
    <td data-l="מצגת דרשה">${has ? srFile(info) : `<span class="sr-none">עוד לא הועלתה</span>`}</td>
    ${!maySermons() ? "" : `<td class="sr-act" data-l="פעולות">${PT.missing ? "" : `<div>
      <label class="link-btn">${has ? "החלפה" : "העלאה"}<input type="file" class="sr-in" accept="${accept}" data-pt-file="${iso}" aria-label="${has ? "החלפת" : "העלאת"} מצגת הדרשה של ${day}"></label>
      <button class="link-btn" data-pt="link" data-iso="${iso}" aria-label="לינק לדובר/ת של ${day}">לינק לדובר/ת</button>
      ${has ? `<button class="link-btn${armed ? " sr-armed" : ""}" data-pt="clear" data-iso="${iso}">${armed ? "לחיצה נוספת להסרה" : "הסרה"}</button>` : ""}</div>`}</td>`}</tr>`;
}

// past sermons, newest first: every video, plus a speaker's file of a meeting whose video isn't up (yet)
function srPast() {
  const withVideo = new Set(SR.videos.map((v) => v.date));
  const files = Object.values(PT.info).filter((i) => i.file_path && ptPast(i.meeting_date) && !withVideo.has(i.meeting_date));
  return [...SR.videos.map((v) => ({ date: v.date || "", title: v.title, series: v.series || [], id: v.id, info: PT.info[v.date]?.file_path ? PT.info[v.date] : null })),
    ...files.map((i) => ({ date: i.meeting_date, title: "", series: [], id: null, info: i }))].sort((a, b) => b.date.localeCompare(a.date));
}
const srPlain = (s) => String(s || "").normalize("NFD").replace(/[\u0591-\u05C7]/g, "").toLowerCase(); // search without vowel marks
function srPastHtml() {
  const words = srPlain(SR.q).split(/\s+/).filter(Boolean);
  const list = srPast().filter((x) => { const t = srPlain([x.title, ...x.series, x.date.split("-").reverse().join("/"), x.info?.file_name, state.plans?.get(x.date)?.speaker, state.plans?.get(x.date)?.series, state.plans?.get(x.date)?.topic].join(" ")); return words.every((w) => t.includes(w)); });
  if (!list.length) return `<p class="status">לא נמצאו דרשות לחיפוש הזה</p>`;
  return `<p class="hint" role="status">${list.length} דרשות</p><div class="duty-table"><table class="sr-table sr-old"><thead><tr><th>תאריך</th><th>נושא</th><th class="sr-wide">סדרה</th><th class="sr-wide">דובר/ת</th><th>מצגת דרשה</th><th>סרטון</th></tr></thead><tbody>${list.slice(0, SR.shown).map((x) => `<tr>
      <td><time datetime="${esc(x.date)}">${esc(x.date ? x.date.split("-").reverse().join("/") : "")}</time></td>
      <td><b>${esc(x.title || state.plans?.get(x.date)?.topic || "דרשה")}</b>${x.title && state.plans?.get(x.date)?.topic ? `<br><small>${esc(state.plans.get(x.date).topic)}</small>` : ""}</td><td class="sr-wide">${x.series.length ? x.series.map(esc).join(" · ") : esc(state.plans?.get(x.date)?.series || "")}</td><td class="sr-wide">${esc(state.plans?.get(x.date)?.speaker || "")}</td>
      <td>${x.info ? srFile(x.info) : `<span class="sr-none">אין</span>`}</td>
      <td>${x.id ? `<a href="https://www.youtube.com/watch?v=${encodeURIComponent(x.id)}" target="_blank" rel="noopener" aria-label="צפייה בדרשה: ${esc(x.title)}">צפייה</a>` : `<span class="sr-none">אין</span>`}</td></tr>`).join("")}</tbody></table></div>
    ${list.length > SR.shown ? `<button class="btn ghost" type="button" data-sr-more>דרשות קודמות</button>` : ""}`;
}

function renderSermons() {
  const el = $("sermons");
  if (!SR.videos || !PT.loaded) { el.innerHTML = `<p class="status">טוען…</p>`; srLoad().then(() => state.tab === "sermons" && renderSermons()); return; }
  ptFreshen(); // a sermon the speaker uploaded meanwhile
  const typing = document.activeElement?.id === "sr-q", at = document.activeElement?.closest?.("[data-sr-topic]"), sel = at && [at.dataset.srTopic, at.selectionStart, at.selectionEnd];
  const next = upcomingMeetings(state.meetings).slice(0, 6);
  el.innerHTML = `<div class="adm-box"><h2>דרשות</h2>
    <p class="adm-hint">${!maySermons() ? `מי דורש/ת בכל אסיפה, באיזו סדרה ועל מה. לצפיה בלבד: את השיבוץ משנה מי שיש לו/ה "דרשות (עריכה)".` : `משבצים כאן דובר/ת וסדרה לכל אסיפה, וכותבים את הקטע או הנושא של הדרשה (נשמר לבד). השיבוץ מופיע ב"האסיפה הקרובה", ולא באתר הקהילה. מעלים את מצגת הדרשה, או שולחים לדובר/ת לינק להעלאה. אפשר להעלות גם מהלשונית "האסיפה הקרובה", וזו אותה מצגת.`}</p>${PT.missing ? ptWarnings() : ""}
    ${next.length ? `<div class="duty-table"><table class="sr-table sr-next"><thead><tr><th>תאריך</th><th class="sr-wide">יום</th><th>מפגש</th><th class="sr-wide">מיקום</th><th>דובר/ת</th><th>סדרה</th><th>קטע / נושא</th><th>מצגת דרשה</th>${maySermons() ? "<th>פעולות</th>" : ""}</tr></thead><tbody>${next.map(srRow).join("")}</tbody></table></div>` : `<p class="adm-hint">אין אסיפות קרובות.</p>`}</div>
    <div class="adm-box"><h2>דרשות קודמות</h2>
    <input class="lg-search" type="search" id="sr-q" placeholder="חיפוש לפי נושא, קטע, סדרה או תאריך" aria-label="חיפוש בדרשות" value="${esc(SR.q)}">
    <div id="sr-past">${srPastHtml()}</div></div>`;
  if (typing) { const q = $("sr-q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  if (sel) { const t = el.querySelector(`[data-sr-topic="${sel[0]}"]`); t?.focus({ preventScroll: true }); t?.setSelectionRange(sel[1], sel[2]); }
}
document.addEventListener("input", (e) => { if (e.target.id === "sr-q") { SR.q = e.target.value; SR.shown = 12; $("sr-past").innerHTML = srPastHtml(); } });
document.addEventListener("click", (e) => { if (e.target.closest("[data-sr-more]")) { SR.shown += 24; $("sr-past").innerHTML = srPastHtml(); } });
// ---------- the plan of a meeting: who preaches (a name with ⏳ until they confirm, exactly like a worship sign-up) and in which series ----------
const srPlan = (iso) => state.plans?.get(iso) || {};
function srSpeaker(iso, day) {
  const p = srPlan(iso), pending = p.status === "pending", n = esc(p.speaker || "");
  if (!maySermons()) return p.speaker ? `<span class="person${pending ? " pending" : ""}"${pending ? ' title="ממתין/ה לאישור"' : ""}>${pending ? "⏳ " : ""}${n}</span>` : `<span class="sr-none">עוד לא שובץ/ה</span>`;
  return p.speaker ? `<span class="person${pending ? " pending" : ""}"${pending ? ' title="ממתין/ה לאישור"' : ""}>${pending ? "⏳ " : p.invite_token ? `<span class="ok" title="אושר">${CHECK_ICON}</span> ` : ""}${n}<button data-sr-notify="${iso}" class="sr-wa" title="הודעה בוואטסאפ / מייל" aria-label="הודעה ל${n}">${WA_ICON}</button><button data-sr-off="${iso}" title="הסרה מהשיבוץ" aria-label="הסרת ${n}">✕</button></span>`
    : `<button class="assign" type="button" data-sr-open="speaker" data-iso="${iso}" aria-haspopup="dialog" aria-label="שיבוץ דובר/ת ב-${day}">+ שיבוץ</button>`;
}
function srSeries(iso, day) {
  const cur = srPlan(iso).series;
  if (!maySermons()) return cur ? `<span>${esc(cur)}</span>` : `<span class="sr-none">עוד לא נבחרה</span>`;
  return `<button class="sr-pick${cur ? "" : " none"}" type="button" data-sr-open="series" data-iso="${iso}" aria-haspopup="dialog" aria-label="סדרה ב-${day}: ${esc(cur || "לא נבחרה")}">${esc(cur || "בחירת סדרה")}</button>`;
}

// free text: the passage (קולוסים ד 1-6) or the subject. Saved on leaving the box or on Enter; what is being typed survives a redraw (SR.draft)
const srTopic = (iso, day) => !maySermons() ? (srPlan(iso).topic ? `<span>${esc(srPlan(iso).topic)}</span>` : `<span class="sr-none">עוד לא נכתב</span>`) : `<textarea class="sr-topic" rows="1" maxlength="200" data-sr-topic="${iso}" placeholder="קטע או נושא" aria-label="קטע או נושא הדרשה של ${day}">${esc(SR.draft[iso] ?? srPlan(iso).topic ?? "")}</textarea>`;
document.addEventListener("input", (e) => { if (e.target.matches?.("[data-sr-topic]")) SR.draft[e.target.dataset.srTopic] = e.target.value; });
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && e.target.matches?.("[data-sr-topic]")) { e.preventDefault(); e.target.blur(); } });
document.addEventListener("focusout", async (e) => {
  if (!e.target.matches?.("[data-sr-topic]") || !e.target.isConnected) return;
  const iso = e.target.dataset.srTopic, typed = SR.draft[iso];
  if (typed === undefined) return;
  const v = typed.replace(/\s+/g, " ").trim();
  if (v === (srPlan(iso).topic || "")) { delete SR.draft[iso]; e.target.value = v; return; }
  if (!(await srSave(iso, { topic: v || null }))) return; // the text stays in the box, to try again
  if (SR.draft[iso] === typed) { delete SR.draft[iso]; const t = document.querySelector(`[data-sr-topic="${iso}"]`); if (t) t.value = v; }
  toast(`${ptDay(iso)} · ${v ? "הקטע / הנושא נשמר ✓" : "הקטע / הנושא הוסר"}`);
});

// the list opens under the button, with a search line on top; a name that isn't there is added from the same line
let srPop = null;
function srClose(focus) {
  if (!srPop) return;
  const { el, iso, k } = srPop; srPop = null; el.remove();
  if (focus) document.querySelector(`[data-sr-open="${k}"][data-iso="${iso}"], [data-sr-notify="${iso}"]`)?.focus();
}
function srPlace() {
  const b = srPop && document.querySelector(`[data-sr-open="${srPop.k}"][data-iso="${srPop.iso}"]`);
  if (!b) return;
  const r = b.getBoundingClientRect(), el = srPop.el, h = el.offsetHeight, w = el.offsetWidth, below = innerHeight - r.bottom;
  el.style.top = Math.max(8, below >= h + 8 || below >= r.top ? Math.min(r.bottom + 4, innerHeight - h - 8) : r.top - h - 4) + "px";
  el.style.left = Math.min(innerWidth - w - 8, Math.max(8, r.right - w)) + "px";
}
function srOpen(b) {
  const same = srPop && srPop.k === b.dataset.srOpen && srPop.iso === b.dataset.iso;
  srClose();
  if (same) return;
  const el = document.createElement("div"), k = b.dataset.srOpen;
  el.className = "sr-pop"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", k === "speaker" ? "בחירת דובר/ת" : "בחירת סדרה");
  el.innerHTML = `<input type="search" placeholder="${k === "speaker" ? "חיפוש שם" : "חיפוש סדרה, או שם של סדרה חדשה"}" aria-label="חיפוש" maxlength="120" autocomplete="off"><div class="sr-opts"></div>`;
  document.body.append(el);
  srPop = { el, k, iso: b.dataset.iso };
  srOptions(); srPlace(); el.querySelector("input").focus({ preventScroll: true });
}
function srOptions() {
  const { el, k, iso } = srPop, raw = el.querySelector("input").value.replace(/\s+/g, " ").trim(), words = srPlain(raw).split(" ").filter(Boolean), cur = srPlan(iso)[k];
  if (srPop.add) { srAddOptions(words); return; }
  const all = k === "speaker" ? SR.people.filter((n) => !GROUPS.includes(n)).sort((a, b) => a.localeCompare(b, "he")) : SR.series.filter((s) => s.open).map((s) => s.name);
  const hit = all.filter((n) => words.every((w) => srPlain(n).includes(w))), exact = all.some((n) => srPlain(n) === srPlain(raw));
  el.querySelector(".sr-opts").innerHTML = (k === "speaker" && !raw ? `<p class="sr-cap">מורשים לדרשות</p>` : "") + hit.map((n) => `<div class="sr-opt"><button type="button" data-sr-set="${esc(n)}"${n === cur ? ' aria-current="true"' : ""}>${esc(n)}</button>${k === "series" ? `<button type="button" class="sr-end" data-sr-end="${esc(n)}" aria-label="הסרת הסדרה ${esc(n)} מהרשימה">הסרה מהרשימה</button>` : ""}</div>`).join("")
    + (raw && !exact ? `<div class="sr-opt"><button type="button" class="sr-new" data-sr-set="${esc(raw)}" data-new>${k === "speaker" ? "דובר/ת אורח/ת" : "➕ סדרה חדשה"}: ${esc(raw)}</button></div>` : "")
    + (!hit.length && !raw ? `<p class="sr-none">אין עדיין רשימה. כותבים שם למעלה.</p>` : "")
    + (cur && !raw ? `<div class="sr-opt"><button type="button" class="sr-none" data-sr-set="">בלי סדרה</button></div>` : "")
    + (k === "speaker" && isAdmin ? `<div class="sr-opt sr-add"><button type="button" class="sr-new" data-sr-add>➕ הוספת אנשים לדרשות</button></div>` : "")
    + (k === "speaker" && !raw ? `<p class="hint">לדובר/ת אורח/ת: כותבים את השם בחיפוש.</p>` : "");
}
// "add people to the sermons" (admins, Uriya 26.12): the other users of the site; choosing one gives "דרשות (צפיה)", and the person joins the list above
function srAddOptions(words) {
  const box = srPop.el.querySelector(".sr-opts"), list = ppl.list.filter((p) => p.name && !p.sermons && !p.sermons_edit && !GROUPS.includes(p.name)).sort((a, b) => a.name.localeCompare(b.name, "he"));
  const hit = list.filter((p) => words.every((w) => srPlain(p.name).includes(w)));
  box.innerHTML = `<div class="sr-opt"><button type="button" class="sr-none" data-sr-back>→ חזרה לרשימה</button></div><p class="sr-cap">הוספת אנשים לדרשות</p>`
    + (srPop.wait ? `<p class="sr-none">טוען…</p>` : hit.map((p) => `<div class="sr-opt"><button type="button" data-sr-grant="${esc(p.email)}">${esc(p.name)}</button></div>`).join("")
      || `<p class="sr-none">אין מישהו נוסף בשם הזה בלשונית "משתמשים".</p>`);
}
async function srAddMode(on) {
  const pop = srPop, input = pop.el.querySelector("input");
  pop.add = on; pop.wait = on; input.value = ""; srOptions(); srPlace(); input.focus({ preventScroll: true });
  if (!on) return;
  await loadPeople();
  pop.wait = false;
  if (srPop === pop && pop.add) { srOptions(); srPlace(); }
}
// an admin is in the list only when added to it: the role is kept beside the admin rights, which don't change (setRole would replace them)
const srAdminRole = (p) => () => p.editor ? sb.from("duty_editors").update({ roles: [...new Set([...(p.editor.roles || []), "sermons"])] }).eq("email", p.editor.email)
  : sb.from("duty_editors").insert({ email: p.email, display_name: p.name || null, phone: p.phone || null, roles: ["sermons"] });
async function srGrant(email) {
  const p = personOf(email), pop = srPop;
  if (!p || !confirm(`להוסיף את ${p.name} לדרשות?${p.admin ? "" : ` זה נותן "דרשות (צפיה)": אפשר לשבץ אותו/ה, והלשונית הזאת תיפתח לו/ה לצפיה בלבד.`}`)) return;
  pop.wait = true; srOptions();
  if (await saveSteps(`${p.name} נוסף/ה לדרשות ✓`, ...(p.admin ? [srAdminRole(p)] : setRole(p, [...roleOf(p).split(","), "sermons"].filter(Boolean).join(","))))) {
    const { data } = await sb.rpc("sermon_people");
    if (data) SR.people = data;
  }
  if (srPop === pop) srAddMode(false);
}
document.addEventListener("input", (e) => { if (srPop?.el.contains(e.target)) { srOptions(); srPlace(); } });
addEventListener("scroll", srPlace, { passive: true, capture: true }); addEventListener("resize", srPlace);
document.addEventListener("keydown", (e) => {
  if (!srPop) return;
  if (e.key === "Escape") { srClose(true); return; }
  if (!srPop.el.contains(e.target)) return;
  const opts = [...srPop.el.querySelectorAll("[data-sr-set], [data-sr-grant]")], i = opts.indexOf(e.target);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const n = i + (e.key === "ArrowDown" ? 1 : -1); (opts[n] || (n < 0 ? srPop.el.querySelector("input") : opts[opts.length - 1]))?.focus(); }
  else if (e.key === "Enter" && e.target.matches("input") && e.target.value.trim()) { e.preventDefault(); opts[0]?.click(); }
});

async function srSave(iso, patch) {
  const { data, error } = await sb.from("meeting_sermons").upsert({ meeting_date: iso, ...patch, updated_at: new Date().toISOString() }, { onConflict: "meeting_date" }).select();
  if (error || !data?.length) { if (error) console.error(error); toast("השמירה נכשלה", { error: true }); return false; }
  state.plans.set(iso, { ...srPlan(iso), meeting_date: iso, ...patch });
  return true;
}
// the message: the same text, links and dialog as the worship team's (inviteText / showInviteDialog in ws.js)
function srInviteText(iso) {
  const p = srPlan(iso), mt = state.meetings.find((x) => x.iso === iso);
  const base = location.origin + location.pathname.replace(/[^/]*$/, "") + "respond.html?k=sermon&t=" + p.invite_token;
  return `היי ${p.speaker.split(" ")[0]}!\n` +
    `שובצת ל*דרשה* ב${mt ? `${meetingKind(mt)}, ` : ""}*${iso.split("-").reverse().join("/")}*${mt?.place ? ` (${mt.place})` : ""}${p.series ? `, בסדרה ${p.series}` : ""}.\n` +
    (p.topic ? `קטע / נושא: *${p.topic}*\n` : "") +
    `שיבץ/ה: ${myName()}\n\n` +
    `✅ לאישור: ${base}&a=yes\n` +
    `❌ לא אוכל (עם סיבה): ${base}&a=no\n\n` +
    `_הודעה ממערכת ניהול · קהילת אור השרון_`;
}
async function srNotify(iso, title) {
  const p = srPlan(iso);
  if (!p.invite_token && !(await srSave(iso, { invite_token: crypto.randomUUID(), invited_by: user?.email || null }))) return;
  const { data } = await sb.rpc("sermon_contact", { p_name: p.speaker });
  showInviteDialog({ name: p.speaker }, data || {}, { token: srPlan(iso).invite_token, pending: p.status === "pending", date: iso, sermon: true }, srInviteText(iso), title);
}
async function srConfirmed(iso) {
  if (!(await srSave(iso, { status: "confirmed" }))) return;
  document.getElementById("invite-dialog")?.close();
  toast("השיבוץ אושר ✅"); renderSermons();
}
document.addEventListener("click", async (e) => {
  const open = e.target.closest("[data-sr-open]");
  if (open) { srOpen(open); return; }
  const wa = e.target.closest("[data-sr-notify]");
  if (wa) { srNotify(wa.dataset.srNotify, `הודעה ל${esc(srPlan(wa.dataset.srNotify).speaker)}`); return; }
  const off = e.target.closest("[data-sr-off]");
  if (off) {
    const iso = off.dataset.srOff;
    if (!confirm(`להסיר את ${srPlan(iso).speaker} מהדרשה של ${ptDay(iso)}?`)) return;
    if (await srSave(iso, { speaker: null, status: null, invite_token: null, invited_by: null })) toast("הוסר/ה מהשיבוץ");
    renderSermons(); return;
  }
  if (!srPop) return;
  if (!srPop.el.contains(e.target)) { if (e.target.isConnected) srClose(); return; }
  const end = e.target.closest("[data-sr-end]");
  if (end) {
    const name = end.dataset.srEnd;
    if (!confirm(`להסיר את "${name}" מרשימת הסדרות? מתאים לסדרה שנגמרה. אסיפות שכבר שובצו אליה לא משתנות.`)) return;
    const { data, error } = await sb.from("sermon_series").update({ open: false }).eq("name", name).select();
    if (error || !data?.length) { toast("השמירה נכשלה", { error: true }); return; }
    SR.series.find((x) => x.name === name).open = false; toast(`${name}: הוסרה מהרשימה`);
    if (srPop) { srOptions(); srPlace(); } return;
  }
  if (e.target.closest("[data-sr-add]")) { srAddMode(true); return; }
  if (e.target.closest("[data-sr-back]")) { srAddMode(false); return; }
  const grant = e.target.closest("[data-sr-grant]");
  if (grant) { srGrant(grant.dataset.srGrant); return; }
  const set = e.target.closest("[data-sr-set]");
  if (!set) return;
  const { iso, k } = srPop, v = set.dataset.srSet;
  srClose();
  if (k === "speaker") {
    // every speaker is pending ⏳ until they confirm from the link, or until "לא צריך אישור"
    const ok = await srSave(iso, { speaker: v, status: "pending", invite_token: crypto.randomUUID(), invited_by: user?.email || null });
    renderSermons();
    if (ok) await srNotify(iso, `${esc(v)} שובץ/ה, ממתין/ה לאישור ⏳`);
    return;
  }
  if ("new" in set.dataset) {
    // a new series, or one that had ended and is opened again
    const old = SR.series.find((x) => srPlain(x.name) === srPlain(v)), name = old?.name || v;
    const { error } = await sb.from("sermon_series").upsert({ name, open: true }, { onConflict: "name" });
    if (error) { toast("השמירה נכשלה", { error: true }); return; }
    old ? (old.open = true) : SR.series.push({ name, open: true });
    if (await srSave(iso, { series: name })) toast(`${ptDay(iso)} · סדרה: ${name}`);
  } else if (await srSave(iso, { series: v || null })) toast(v ? `${ptDay(iso)} · סדרה: ${v}` : "הסדרה הוסרה");
  renderSermons();
  document.querySelector(`[data-sr-open="series"][data-iso="${iso}"]`)?.focus();
});
