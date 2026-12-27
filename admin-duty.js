// The management site (WorshipAndSound) → "תורניות" and "אסיפות שבת" (until 2026-12-26 on admin.html). "תורניות": which phones belong to each duty team (duty.sql → duty_teams), a preview of the weekly WhatsApp
// reminder, and the latest swaps. The reminder itself goes out automatically every Sunday at 10:00 from a job on Liah's
// computer (my-aios: automations/jobs/duty_reminder.py) — it reads the same teams and builds the same text as here.
// Uses sb / esc / $ / toast / user from ws.js, siteAcc / normPhone / fmtPhone / loadContacts from contacts.js,
// loadMeetings / upcomingMeetings / meetingKind / dutyTeams / SATURDAY_TIMES from schedule.js.

const dutyAdm = { loaded: false, missing: false, teams: {}, swaps: [], meetings: [], open: null };

// dutyReminderText(firstName, meeting) lives in schedule.js (shared with duty-send.html)

async function dutyLoad() {
  if (!siteAcc.loaded) await loadContacts();
  const [ms, t, s] = await Promise.all([
    loadMeetings().catch(() => []),
    sb.from("duty_teams").select("*"),
    sb.from("duty_swaps").select("*").order("created_at", { ascending: false }).limit(10),
  ]);
  dutyAdm.meetings = upcomingMeetings(ms);
  dutyAdm.missing = !!t.error;
  dutyAdm.teams = Object.fromEntries((t.data || []).map((r) => [r.name, r.phones || []]));
  dutyAdm.swaps = s.data || [];
  dutyAdm.loaded = true;
}

// "רנדי ומירי" → ["רנדי", "מירי"]; "משפחת רוז" → ["רוז"]; "חגית ואבירם" → ["חגית", "אבירם"]
function dutyTokens(team) {
  return team.replace(/משפחת|משפ'/g, " ").split(/[\s&+/]+/).map((w) => w.replace(/^ו(?=[א-ת]{2})/, "")).filter((w) => w.length >= 2);
}
// phones from the entry list whose name contains a token as a word
function dutySuggest(team) {
  const phones = siteAcc.phones || [];
  return dutyTokens(team).map((tok) => {
    const re = new RegExp(`(^|[\\s"'(])ו?${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[\\s"'),.-])`);
    return { tok, hits: phones.filter((p) => re.test(" " + (p.name || "") + " ")) };
  }).map((x, _, all) => {
    // "אור וטימור": two people named אור — prefer the one who shares a surname with טימור (a couple / family)
    if (x.hits.length < 2) return x;
    const last = (n) => String(n || "").trim().split(/\s+/).pop();
    const fam = new Set(all.filter((y) => y !== x && y.hits.length === 1).map((y) => last(y.hits[0].name)));
    const same = x.hits.filter((h) => fam.has(last(h.name)));
    return same.length === 1 ? { tok: x.tok, hits: same } : x;
  });
}

const dutyName = (phone) => (siteAcc.phones || []).find((p) => p.phone === phone)?.name || fmtPhone(phone);

function renderDuty() {
  const el = $("adm-duty");
  el.hidden = !mayEdit("duty"); // "תורניות (צפיה)": the roster only, without the phone numbers
  if (el.hidden) return;
  if (!dutyAdm.loaded) { el.innerHTML = `<h2>טלפונים ותזכורות</h2><p class="adm-hint">טוען…</p>`; dutyLoad().then(renderDuty); return; }
  if (dutyAdm.missing) {
    el.innerHTML = `<h2>טלפונים ותזכורות</h2><p class="db-warning">כדי לשייך טלפונים לצוותים, לשלוח תזכורות ולאפשר החלפות, צריך להריץ ב-Supabase את <b dir="ltr">duty.sql</b>.</p>`;
    return;
  }
  const inRoster = new Set(dutyAdm.meetings.flatMap((m) => dutyTeams(m.duty)));
  // teams in the coming roster first, then teams saved here that aren't scheduled yet (e.g. a new team)
  const names = [...inRoster, ...Object.keys(dutyAdm.teams).filter((n) => !inRoster.has(n)).sort((a, b) => a.localeCompare(b, "he"))];
  const unmapped = [...inRoster].filter((n) => !(dutyAdm.teams[n] || []).length);
  const teamRow = (n) => {
    const saved = dutyAdm.teams[n] || [];
    const sug = saved.length ? [] : dutySuggest(n);
    const sugHtml = sug.map(({ tok, hits }) => hits.length === 1
      ? `<button class="duty-chip sug" data-duty-add="${esc(n)}" data-phone="${hits[0].phone}">＋ ${esc(hits[0].name)}</button>`
      : hits.length > 1 ? `<span class="duty-pick">"${esc(tok)}" — כמה אפשרויות: ${hits.map((h) => `<button class="duty-chip amb" data-duty-add="${esc(n)}" data-phone="${h.phone}">${esc(h.name)} <small dir="ltr">${fmtPhone(h.phone)}</small></button>`).join("")}</span>`
      : `<span class="duty-miss">"${esc(tok)}" לא נמצא/ה ברשימה</span>`).join("");
    const one = sug.length && sug.every((x) => x.hits.length === 1);
    return `<li class="duty-team${saved.length ? "" : " unmapped"}">
      <strong>${esc(n)}${inRoster.has(n) ? "" : ` <small class="adm-hint">(עוד לא משובץ/ת)</small> <button class="link-btn" data-duty-drop="${esc(n)}">מחיקת הצוות</button>`}</strong>
      ${dutyAdm.meetings.filter((m) => dutyTeams(m.duty).includes(n)).map((m) =>
        `<span class="duty-when">📅 ${esc(meetingKind(m))} · יום ${esc(m.day)} ${m.dateText.slice(0, 5)} · 📍 ${esc(m.place || "מקום יעודכן")}</span>`).join("")}
      <span class="duty-phones">${saved.map((p) => `<span class="duty-chip">${esc(dutyName(p))} <small dir="ltr">${fmtPhone(p)}</small> <button class="link-btn" data-duty-del="${esc(n)}" data-phone="${p}" aria-label="הסרה">✕</button></span>`).join("")}
        ${sugHtml}${one ? `<button class="adm-btn duty-all" data-duty-all="${esc(n)}">אישור ההתאמה</button>` : ""}</span>
      <select data-duty-pick="${esc(n)}" aria-label="הוספת טלפון ל${esc(n)}"><option value="">+ הוספה מהרשימה…</option>${(siteAcc.phones || []).map((p) => `<option value="${p.phone}">${esc(p.name || "")} · ${fmtPhone(p.phone)}</option>`).join("")}</select>
    </li>`;
  };
  // the coming week's reminder (Sunday → Saturday)
  const next = dutyAdm.meetings.filter((m) => dutyTeams(m.duty).length).slice(0, 2);
  const preview = next.map((m) => `<div class="duty-rem">
      <h4>${esc(meetingKind(m))} · ${m.dateText.slice(0, 5)} — ${esc(m.duty)}</h4>
      ${dutyTeams(m.duty).map((n) => (dutyAdm.teams[n] || []).map((p) => {
        const first = ((siteAcc.phones || []).find((x) => x.phone === p)?.name || "").trim().split(/\s+/)[0];
        return `<div class="duty-msg"><span>${esc(dutyName(p))}</span>
          <a class="adm-btn" target="_blank" rel="noopener" href="https://wa.me/${("972" + p.replace(/^0/, ""))}?text=${encodeURIComponent(dutyReminderText(first, m))}">שליחה ידנית</a></div>`;
      }).join("") || `<p class="duty-miss">${esc(n)}: אין טלפון — לא תצא תזכורת</p>`).join("")}
    </div>`).join("");
  const sample = next[0] ? dutyReminderText("[שם התורן/ית]", next[0]) : "";   // each message uses that person's own first name
  const swapRow = (s) => `<li><span>${s.from_date.slice(8, 10)}/${s.from_date.slice(5, 7)} ${esc(s.from_team)} ⇄ ${s.to_date.slice(8, 10)}/${s.to_date.slice(5, 7)} ${esc(s.to_team)}</span>
    <small>${{ pending: "ממתינה לאישור", approved: "אושרה ✓", declined: "נדחתה", cancelled: "בוטלה" }[s.status]} · ${esc(s.req_name || "")}</small>
    ${s.status === "approved" || s.status === "pending" ? `<button class="link-btn" data-duty-cancel="${s.id}">ביטול</button>` : ""}</li>`;
  el.innerHTML = `<h2>טלפונים ותזכורות</h2>
    <p class="adm-hint">כל יום ראשון ב-10:00 מיכל מקבלת בוואטסאפ לינק לעמוד שליחה, ומשם שולחת לתורנים של השבוע מהוואטסאפ שלה, בלחיצה לכל אחד. לכל צוות צריך לשייך את הטלפונים שלו — פעם אחת.</p>
    ${unmapped.length ? `<p class="sa-alert" role="alert">⚠ בלי טלפון (לא יקבלו תזכורת ולא יוכלו להתחלף): ${unmapped.map(esc).join(", ")}</p>` : ""}
    <h3>צוותים וטלפונים</h3>
    <ul class="duty-teams">${names.map(teamRow).join("") || `<li>אין שיבוצים קרובים</li>`}</ul>
    <form class="duty-new" data-duty-new>
      <input name="team" maxlength="60" required placeholder="שם צוות חדש, למשל: דוד ושרה" aria-label="שם צוות חדש">
      <button class="adm-btn">+ הוספת צוות</button>
    </form>
    <p class="adm-hint">אחרי ההוספה משייכים לצוות טלפונים, והוא מופיע לבחירה בשיבוץ של מיכל.</p>
    <h3>התזכורת הקרובה</h3>
    ${sample ? `<pre class="duty-sample">${esc(sample)}</pre>` : ""}
    ${preview || `<p class="adm-hint">אין תורנות קרובה.</p>`}
    <h3>החלפות אחרונות</h3>
    <ul class="adm-list duty-swaps">${dutyAdm.swaps.map(swapRow).join("") || `<li class="adm-hint">עוד אין</li>`}</ul>`;
}

async function dutySave(team, phones) {
  const { error } = await sb.from("duty_teams").upsert({ name: team, phones, updated_at: new Date().toISOString() });
  if (error) { toast("השמירה נכשלה"); return; }
  dutyAdm.teams[team] = phones; renderDuty(); toast("נשמר");
}
document.addEventListener("click", async (e) => {
  const add = e.target.closest("[data-duty-add]"), del = e.target.closest("[data-duty-del]");
  const all = e.target.closest("[data-duty-all]"), cancel = e.target.closest("[data-duty-cancel]");
  if (add) { const n = add.dataset.dutyAdd; dutySave(n, [...new Set([...(dutyAdm.teams[n] || []), add.dataset.phone])]); }
  else if (del) { const n = del.dataset.dutyDel; dutySave(n, (dutyAdm.teams[n] || []).filter((p) => p !== del.dataset.phone)); }
  else if (all) { const n = all.dataset.dutyAll; dutySave(n, [...new Set(dutySuggest(n).map((x) => x.hits[0].phone))]); }
  else if (e.target.closest("[data-duty-drop]")) {
    const n = e.target.closest("[data-duty-drop]").dataset.dutyDrop;
    if (!confirm(`למחוק את הצוות "${n}"?`)) return;
    const { error } = await sb.from("duty_teams").delete().eq("name", n);
    if (error) { toast("המחיקה נכשלה"); return; }
    delete dutyAdm.teams[n]; renderDuty(); toast("נמחק");
  }
  else if (cancel) {
    if (!confirm("לבטל את ההחלפה? השיבוץ באתר יחזור למה שהיה.")) return;
    const { error } = await sb.from("duty_swaps").update({ status: "cancelled", decided_at: new Date().toISOString() }).eq("id", Number(cancel.dataset.dutyCancel));
    toast(error ? "הביטול נכשל" : "בוטל"); dutyAdm.loaded = false; renderDuty();
  }
});
document.addEventListener("submit", (e) => {
  const f = e.target.closest("[data-duty-new]");
  if (!f) return;
  e.preventDefault();
  const n = f.team.value.replace(/\s+/g, " ").trim().replace(/,/g, " ");   // a comma separates teams in the roster
  if (!n) return;
  if (dutyAdm.teams[n]) { toast("הצוות כבר קיים"); return; }
  dutySave(n, []);
});
document.addEventListener("change", (e) => {
  const s = e.target.closest("[data-duty-pick]");
  if (!s || !s.value) return;
  const n = s.dataset.dutyPick; dutySave(n, [...new Set([...(dutyAdm.teams[n] || []), s.value])]);
});

// "תורניות" tab, top part: the same roster editor as Michal's page (duty-roster.js), saving straight to duty_roster
// (RLS: admins + duty contributors — duty.sql / duty_editors.sql). Teams come from duty_teams.
let rosterEd = null;
function renderRosterAdmin() {
  const el = $("adm-roster");
  if (!rosterEd) {
    el.innerHTML = `<h2>שיבוץ התורנויות</h2>
      <p class="adm-hint">${mayEdit("duty") ? "השיבוץ שמופיע באתר. כל שינוי נשמר מיד ומופיע לכולם. מיכל עורכת את אותו שיבוץ מהלינק שלה." : `השיבוץ שמופיע באתר. לצפיה בלבד: משנה אותו מי שיש לו/ה "תורניות (עריכה)".`}</p>
      <div id="adm-roster-box"><p class="adm-hint">טוען…</p></div>`;
    rosterEd = dutyRosterEditor($("adm-roster-box"), {
      save: async (r) => {
        await rosterBaseline(r.meeting_date);
        const { error } = await sb.from("duty_roster").upsert({ ...r, updated_at: new Date().toISOString(), updated_by: (user && user.email) || "admin" });
        return error ? { error: /duty_roster/.test(error.message || "") && /exist|find/i.test(error.message || "") ? "missing" : "save" } : {};
      },
      teams: async () => {
        const { data, error } = await sb.from("duty_teams").select("name, phones");
        if (error) throw error;
        return (data || []).map((t) => ({ name: t.name, phones: (t.phones || []).length })).sort((a, b) => a.name.localeCompare(b.name, "he"));
      },
      teamsHint: `צוות חדש מקבל טלפונים למטה, ב"צוותים וטלפונים".`,
      onSaved: () => { dutyAdm.loaded = false; if (typeof meetingsChanged === "function") meetingsChanged(); },
      readOnly: !mayEdit("duty"),
      noAdd: true,   // new meetings: the "אסיפות שבת" tab   // the duty tab reloads with the new roster
    });
  }
  rosterEd.reload();
}

// Admin → "אסיפות שבת": the coming meetings — change a date or place, add or delete a meeting. Saved in duty_roster
// (same table as "שיבוצים"), and an edit here beats the Google Drive sheet for that date until the sheet changes
// that date again — the latest change wins (schedule.js → sheetAllows). Duty teams are set in "תורניות".
const MEET_PLACES = ["כפר הבפטיסטים, צ׳אפל", "כפר הבפטיסטים, אוהל גדול", "משמר השרון"];
const MEET_KINDS = ["אסיפה", "קבלת שבת"];
const meetAdm = { list: [], places: [...MEET_PLACES], kinds: [...MEET_KINDS], busy: false };

// a date that was never edited here lives only in the Google sheet: its line is written down first as it is, so the change
// log can tell what really changed (site_members.sql → log_duty)
async function rosterBaseline(iso) {
  const m = [...meetAdm.list, ...dutyAdm.meetings].find((x) => x.iso === iso);
  if (m) await sb.from("duty_roster").upsert({ meeting_date: iso, day: m.day, place: m.place || "", kind: m.kind || "", duty: m.duty || "", notes: m.notes || "", deleted: false, updated_by: "sheet" }, { onConflict: "meeting_date", ignoreDuplicates: true });
}
async function meetSave(row) {
  await rosterBaseline(row.meeting_date);
  const { error } = await sb.from("duty_roster").upsert({ ...row, updated_at: new Date().toISOString(), updated_by: (user && user.email) || "admin" });
  if (error) { toast("השמירה נכשלה"); return false; }
  dutyAdm.loaded = false;   // the duty tab reloads with the new dates
  if (typeof meetingsChanged === "function") meetingsChanged();   // the sign-up and next-meeting tabs too (ws.js)
  return true;
}
const meetRow = (m, extra = {}) => ({ meeting_date: m.iso, day: m.day, place: m.place || "", kind: m.kind || "", duty: m.duty || "", notes: m.notes || "", deleted: false, ...extra });

function renderMeetingsAdmin() {
  const el = $("adm-meetings");
  if (!el.innerHTML) el.innerHTML = `<h2>אסיפות שבת</h2><p class="adm-hint">טוען…</p>`;
  Promise.all([loadMeetings().catch(() => []), sb.from("duty_roster").select("place, kind")]).then(([ms, r]) => {
    meetAdm.list = upcomingMeetings(ms);
    const used = [...ms.map((m) => m.place), ...((r && r.data) || []).map((x) => x.place)].filter(Boolean);
    meetAdm.places = [...new Set([...MEET_PLACES, ...meetAdm.places, ...used])];
    const kinds = [...ms.map((m) => m.kind), ...((r && r.data) || []).map((x) => x.kind)].filter(Boolean);
    meetAdm.kinds = [...new Set([...MEET_KINDS, ...meetAdm.kinds, ...kinds])];
    drawMeetings();
  });
}

function placeSelect(cur, attr) {
  const opts = [...new Set([...meetAdm.places, ...(cur ? [cur] : [])])];
  return `<select ${attr} aria-label="מיקום">${opts.map((p) => `<option${p === cur ? " selected" : ""}>${esc(p)}</option>`).join("")}<option value="__new">+ מיקום חדש…</option></select>`;
}

// the meeting kind: chosen from the list; the day's own kind (שבת = אסיפה, שישי = קבלת שבת) is saved as "" so it follows the day
function kindSelect(cur, attr) {
  const opts = [...new Set([...meetAdm.kinds, ...(cur ? [cur] : [])])];
  return `<select ${attr} aria-label="סוג המפגש">${opts.map((k) => `<option${k === cur ? " selected" : ""}>${esc(k)}</option>`).join("")}<option value="__new">+ סוג חדש…</option></select>`;
}

// a date field shown as DD/MM/YYYY whatever the browser's language; a click opens the browser's calendar
const dmy = (iso) => iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "DD/MM/YYYY";
const dateField = (iso, attr) => `<span class="meet-date" role="button" tabindex="0" aria-label="תאריך ${dmy(iso)}"><span class="meet-date-text${iso ? "" : " empty"}">${dmy(iso)}</span> 📅
  <input type="date" ${attr} value="${iso || ""}" tabindex="-1" aria-hidden="true"></span>`;

function drawMeetings() {
  const el = $("adm-meetings");
  if (!mayEdit("meetings")) { // "אסיפות שבת (צפיה)": everyone with "גישה לניהול"
    el.innerHTML = `<h2>אסיפות שבת</h2><p class="adm-hint">האסיפות הקרובות. לצפיה בלבד: משנה אותן מי שיש לו/ה "אסיפות שבת (עריכה)".</p>
      ${meetAdm.list.length ? `<div class="duty-table"><table><thead><tr><th>תאריך</th><th>יום</th><th>מפגש</th><th>מיקום</th><th>תורנות</th></tr></thead><tbody>${meetAdm.list.map((m) =>
        `<tr><td>${dmy(m.iso)}</td><td>${esc(m.day)}</td><td>${esc(meetingKind(m))}</td><td>${esc(m.place || "")}</td><td class="adm-hint">${esc(m.duty || "טרם שובץ")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="adm-hint">אין אסיפות קרובות.</p>`}`;
    return;
  }
  const rows = meetAdm.list.map((m) => `<tr data-meet="${m.iso}">
      <td>${dateField(m.iso, "data-meet-date")}</td>
      <td>${esc(m.day)}</td><td>${kindSelect(meetingKind(m), "data-meet-kind")}</td>
      <td>${placeSelect(m.place, "data-meet-place")}</td>
      <td class="adm-hint">${esc(m.duty || "טרם שובץ")}</td>
      <td><button class="link-btn" data-meet-del aria-label="מחיקת האסיפה של ${m.dateText.slice(0, 5)}">מחיקה</button></td></tr>`).join("");
  el.innerHTML = `<h2>אסיפות שבת</h2>
    <p class="adm-hint">כל שינוי כאן נשמר מיד ומופיע באתר. גם הקובץ בגוגל דרייב משנה את הלוח: השינוי האחרון קובע, בין אם נעשה כאן ובין אם בקובץ. את התורנות משנים בלשונית "תורניות".</p>
    <form class="duty-new meet-new" data-meet-new>
      <label>תאריך ${dateField("", 'name="date" required')}</label>
      <label>מפגש ${kindSelect("אסיפה", 'name="kind"')}</label>
      <label>מיקום ${placeSelect(MEET_PLACES[0], 'name="place"')}</label>
      <button class="adm-btn">+ הוספת אסיפה</button>
    </form>
    ${rows ? `<div class="duty-table"><table><thead><tr><th>תאריך</th><th>יום</th><th>מפגש</th><th>מיקום</th><th>תורנות</th><th></th></tr></thead>
    <tbody>${rows}</tbody></table></div>` : `<p class="adm-hint">אין אסיפות קרובות.</p>`}`;
}

// "+ מיקום חדש…" in any place list: ask for the name, add it to every list and select it
function meetNewPlace(sel) {
  const p = (prompt("שם המיקום החדש (למשל: כפר הבפטיסטים, אולם)") || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!p) return null;
  if (!meetAdm.places.includes(p)) meetAdm.places.push(p);
  return p;
}

function meetNewKind() {
  const k = (prompt("סוג המפגש החדש (למשל: מסיבת חנוכה, ערב שירה)") || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (k && !meetAdm.kinds.includes(k)) meetAdm.kinds.push(k);
  return k || null;
}

document.addEventListener("change", async (e) => {
  const tr = e.target.closest("#adm-meetings [data-meet]");
  const newForm = e.target.closest("#adm-meetings [data-meet-new]");
  if (newForm && e.target.name === "place" && e.target.value === "__new") {
    const p = meetNewPlace(); const v = p || MEET_PLACES[0];
    e.target.outerHTML = placeSelect(v, 'name="place"'); return;
  }
  if (newForm && e.target.name === "date") {
    const t = e.target.closest(".meet-date").querySelector(".meet-date-text");
    t.textContent = dmy(e.target.value); t.classList.toggle("empty", !e.target.value); return;
  }
  if (newForm && e.target.name === "kind" && e.target.value === "__new") {
    const k = meetNewKind();
    e.target.outerHTML = kindSelect(k || "אסיפה", 'name="kind"'); return;
  }
  if (!tr) return;
  const m = meetAdm.list.find((x) => x.iso === tr.dataset.meet);
  if (!m) return;
  if (e.target.matches("[data-meet-kind]")) {
    let k = e.target.value;
    if (k === "__new") { k = meetNewKind(); if (!k) { e.target.value = meetingKind(m); return; } }
    if (await meetSave(meetRow(m, { kind: k === meetingKind({ day: m.day }) ? "" : k }))) { toast("נשמר ✓"); renderMeetingsAdmin(); }
  }
  if (e.target.matches("[data-meet-place]")) {
    let p = e.target.value;
    if (p === "__new") { p = meetNewPlace(); if (!p) { e.target.value = m.place; return; } }
    if (await meetSave(meetRow(m, { place: p }))) { toast("נשמר ✓"); renderMeetingsAdmin(); }
  }
  if (e.target.matches("[data-meet-date]")) {
    const iso = e.target.value;
    if (!iso || iso === m.iso) return;
    if (meetAdm.list.some((x) => x.iso === iso)) { toast("כבר יש אסיפה בתאריך הזה"); e.target.value = m.iso; return; }
    const [y, mo, d] = iso.split("-").map(Number);
    const day = HE_DAYS[new Date(y, mo - 1, d).getDay()];
    // move = the new date gets everything (place, duty, notes); the old date is hidden
    if (await meetSave(meetRow(m, { meeting_date: iso, day, kind: day === m.day ? m.kind || "" : "" })) && await meetSave(meetRow(m, { deleted: true }))) {
      toast(`הועבר ל-${iso.slice(8, 10)}/${iso.slice(5, 7)} ✓`); renderMeetingsAdmin();
    }
  }
});
function openDate(w) { const i = w.querySelector("input[type=date]"); try { i.showPicker(); } catch { i.focus(); } }
document.addEventListener("keydown", (e) => { const w = e.target.closest?.("#adm-meetings .meet-date"); if (w && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openDate(w); } });
document.addEventListener("click", async (e) => {
  const w = e.target.closest("#adm-meetings .meet-date");
  if (w) { openDate(w); return; }
  const b = e.target.closest("#adm-meetings [data-meet-del]");
  if (!b) return;
  const m = meetAdm.list.find((x) => x.iso === b.closest("[data-meet]").dataset.meet);
  if (!m || !confirm(`למחוק את האסיפה של ${m.dateText.slice(0, 5)}? היא תוסר מהאתר.`)) return;
  if (await meetSave(meetRow(m, { deleted: true }))) { toast("נמחק"); renderMeetingsAdmin(); }
});
document.addEventListener("submit", async (e) => {
  const f = e.target.closest("#adm-meetings [data-meet-new]");
  if (!f) return;
  e.preventDefault();
  const iso = f.date.value; if (!iso) return;
  const [y, mo, d] = iso.split("-").map(Number);
  const date = new Date(y, mo - 1, d), today = new Date(); today.setHours(0, 0, 0, 0);
  if (date < today) { toast("התאריך כבר עבר"); return; }
  if (meetAdm.list.some((x) => x.iso === iso)) { toast("כבר יש אסיפה בתאריך הזה"); return; }
  const place = f.place.value === "__new" ? MEET_PLACES[0] : f.place.value;
  const day = HE_DAYS[date.getDay()], k = f.kind.value === "__new" ? "" : f.kind.value;
  if (await meetSave({ meeting_date: iso, day, place, kind: k === meetingKind({ day }) ? "" : k, duty: "", notes: "", deleted: false })) { toast("נוספה ✓"); renderMeetingsAdmin(); }
});
