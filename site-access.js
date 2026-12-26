// The "שימושים" tab of the management site (admins only): the entry log of the community site — charts, who watched what, and who came from several devices (site_access.sql,
// site_views.sql, site_members.sql). The people themselves are in users-admin.js.
const fmtWhen = (t) => {
  const d = new Date(t);
  return d.toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "2-digit" }) + " " + d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
};

async function loadSiteAccess() {
  const [ph, lg, vw] = await Promise.all([
    sb.from("site_phones").select("*").order("name"),
    sb.from("site_logins").select("*").eq("ok", true).order("at", { ascending: false }).limit(3000),
    sb.from("site_views").select("*").order("at", { ascending: false }).limit(5000), // who opened which video (site_views.sql)
    loadPeople()]);
  siteAcc.err = (ph.error || lg.error)?.message || "";
  siteAcc.phones = ph.data || [];
  siteAcc.viewsMissing = !!vw.error;
  // a person = their e-mail. Entries and views from the days of the phone entry are joined to the e-mail with that phone;
  // whoever has no e-mail here yet stays under the phone number (r.phone holds the key in both cases)
  const mailOf = new Map(ppl.list.filter((p) => p.phone).map((p) => [p.phone, p.email]));
  const keyed = (rows) => (rows || []).map((r) => ({ ...r, phone: r.email || mailOf.get(r.phone) || r.phone }));
  siteAcc.views = keyed(vw.data);
  siteAcc.logs = keyed(lg.data);
  siteAcc.ok = groupLogs(siteAcc.logs);
}

// one device = its short id (#abc123, kept in the browser by gate.js); the same device on another network (home
// Wi-Fi / cellular) is still one device, with several IP addresses
const devKey = (device) => (String(device || "").match(/#(\w+)$/) || [])[1] || String(device || "");
// group log rows: per phone → { last, count, devices: Map(device id → {device, ips: Set, last, count}) }
function groupLogs(rows) {
  const by = new Map();
  for (const r of rows) {
    let g = by.get(r.phone);
    if (!g) by.set(r.phone, (g = { phone: r.phone, last: r.at, lastRow: r, count: 0, devices: new Map() }));
    g.count += r.hits || 1;
    const k = devKey(r.device);
    const d = g.devices.get(k);
    if (d) { d.count += r.hits || 1; if (r.ip) d.ips.add(r.ip); }
    else g.devices.set(k, { device: r.device, ips: new Set(r.ip ? [r.ip] : []), last: r.at, count: r.hits || 1 });
  }
  return by;
}

const devList = (g) => g ? `<ul class="sa-devs">${[...g.devices.values()].map((d) =>
  `<li><bdi dir="ltr" class="sa-dev">${esc(d.device || "מכשיר לא ידוע")}</bdi><br>${fmtWhen(d.last)}${d.count > 1 ? ` · ${d.count} פעמים` : ""} · <bdi dir="ltr">IP ${esc([...d.ips].join(", ") || "?")}</bdi></li>`).join("")}</ul>` : "";

// an admin may mark a person's devices as fine (devices_ok): it stays quiet until a new device shows up
const okDevs = (key) => { const p = personOf(key); return new Set([...(p?.member?.devices_ok || []), ...(siteAcc.phones.find((x) => x.phone === p?.phone)?.devices_ok || [])]); };
const isFlagged = (g) => !!g && g.devices.size > 1 && [...g.devices.keys()].some((k) => !okDevs(g.phone).has(k));

async function refreshPeople() { await loadSiteAccess(); renderSiteAccess(); }
// the whole page: the report and charts on top, then the views; the people are drawn by users-admin.js in their own tab
function renderSiteAccess() {
  const nameOf = (key) => personOf(key)?.name || siteAcc.phones.find((p) => p.phone === key)?.name || "";
  const isAdminKey = (key) => !!personOf(key)?.admin; // admins are left out of the report, the charts and the views
  const multi = [...siteAcc.ok.values()].filter((g) => personOf(g.phone) && !isAdminKey(g.phone) && isFlagged(g));
  // people who entered from more than one device, at the very top of the page
  const reportHtml = multi.length
    ? `<div class="sa-alert" role="alert"><b>⚠ ${multi.length === 1 ? "אדם אחד נכנס" : `${multi.length} אנשים נכנסו`} לאתר מיותר ממכשיר אחד</b>
      <ul>${multi.map((g) => `<li>${esc(nameOf(g.phone) || "בלי שם")} · <bdi dir="ltr">${esc(g.phone)}</bdi> · <b>${g.devices.size} מכשירים</b>${devList(g)}
        <button class="btn sa-approve" type="button" data-sa-approve="${esc(g.phone)}">✓ זה בסדר, לאשר</button></li>`).join("")}</ul></div>`
    : `<div class="sa-ok">✓ אף אחד לא נכנס לאתר מיותר ממכשיר אחד (בלי המנהלים).</div>`;
  document.getElementById("sa-report").innerHTML = (siteAcc.err ? `<p class="db-warning">${esc(siteAcc.err)}</p>` : "") + reportHtml
    + chartsHtml(siteAcc.logs.filter((r) => !isAdminKey(r.phone)), nameOf, siteAcc.views.filter((r) => !isAdminKey(r.phone)));
  renderViews(nameOf, isAdminKey);
  renderPeople();
}

// ---------- charts (top of the admin page): entries per person, entries per day. Admins left out. ----------
// one entry = one row of the log (a device's visits within 30 minutes are one row)
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const niceMax = (m) => { if (m <= 5) return Math.max(1, m); const p = 10 ** Math.floor(Math.log10(m)); const f = m / p; return (f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
function chartsHtml(rows, nameOf, views = []) {
  if (!rows.length) return `<div class="ch-box"><h2>כניסות לאתר</h2><p class="adm-hint">עוד אין כניסות להציג (בלי המנהלים).</p></div>`;
  const per = new Map();
  for (const r of rows) per.set(r.phone, (per.get(r.phone) || 0) + 1);
  const people = [...per].map(([ph, n]) => ({ ph, n, label: nameOf(ph) || fmtPhone(ph) })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "he"));
  const TOP = 15, top = people.slice(0, TOP), maxP = Math.max(...top.map((u) => u.n));
  const days = [];
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const first = new Date(Math.min(...rows.map((r) => +new Date(r.at)))); first.setHours(12, 0, 0, 0);
  const span = Math.min(29, Math.max(0, Math.round((today - first) / 864e5)));   // days back to the first entry
  for (let i = span; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); days.push({ key: dayKey(d), d, n: 0, who: new Set() }); }
  const byKey = new Map(days.map((x) => [x.key, x]));
  for (const r of rows) { const x = byKey.get(dayKey(new Date(r.at))); if (x) { x.n++; x.who.add(r.phone); } }
  const maxD = niceMax(Math.max(...days.map((x) => x.n)));
  const total30 = days.reduce((a, x) => a + x.n, 0);
  // for a click on a day: who entered and what they opened (views of that day)
  siteAcc.days = new Map(days.map((x) => [x.key, { d: x.d, people: new Map() }]));
  for (const r of rows) { const x = siteAcc.days.get(dayKey(new Date(r.at))); if (!x) continue;
    const p = x.people.get(r.phone) || { name: nameOf(r.phone) || fmtPhone(r.phone), entries: 0, first: r.at, vids: new Map() };
    p.entries++; if (r.at < p.first) p.first = r.at; x.people.set(r.phone, p); }
  for (const v of views) { const x = siteAcc.days.get(dayKey(new Date(v.at))); if (!x) continue;
    const p = x.people.get(v.phone) || { name: nameOf(v.phone) || v.name || fmtPhone(v.phone), entries: 0, first: v.at, vids: new Map() };
    const t = (v.vtype === "hallel" ? "הלל" : v.title || "סרטון") + (v.vdate ? " " + fmtVDate(v.vdate).slice(0, 5) : "");
    p.vids.set(t, (p.vids.get(t) || 0) + (v.hits || 1)); x.people.set(v.phone, p); }
  const spanText = days.length === 1 ? "היום" : `${days.length} הימים האחרונים`;
  const people30 = new Set(rows.filter((r) => byKey.has(dayKey(new Date(r.at)))).map((r) => r.phone)).size;
  const dm = (d) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
  const ticks = [maxD, maxD / 2, 0].filter((t, i, a) => Number.isInteger(t) && a.indexOf(t) === i);
  const word = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const bar = (u) => `<div class="ch-row" tabindex="0" data-tip="${esc(u.label)}: ${word(u.n, "כניסה", "כניסות")}">
      <span class="ch-lbl">${esc(u.label)}</span>
      <span class="ch-track"><span class="ch-bar" style="width:${Math.max(2, (u.n / maxP) * 92)}%"></span><span class="ch-val">${u.n}</span></span></div>`;
  return `<div class="ch-box">
    <h2>כניסות לאתר</h2>
    <p class="adm-hint">${word(total30, "כניסה", "כניסות")} של ${word(people30, "אדם", "אנשים")} ${days.length === 1 ? "היום" : "ב-" + spanText} · בלי המנהלים</p>
    <h3>כניסות לפי אדם <small class="adm-hint">· מאז ${dm(first)}</small></h3>
    <div class="ch-hbars">${top.map(bar).join("")}</div>
    ${people.length > TOP ? `<details class="ch-table"><summary>ועוד ${word(people.length - TOP, "אדם", "אנשים")}</summary><div class="ch-hbars">${people.slice(TOP).map(bar).join("")}</div></details>` : ""}
    <h3>כניסות לפי יום${days.length > 1 ? ` · ${spanText}` : ""} <small class="adm-hint">· לחיצה על עמודה מראה מי נכנס ומה פתח</small></h3>
    <div class="ch-cols-wrap">
      <div class="ch-grid">${ticks.map((t) => `<div class="ch-gl" style="bottom:${(t / maxD) * 100}%"><span>${t}</span></div>`).join("")}</div>
      <div class="ch-cols">${days.map((x) => `<div class="ch-slot${siteAcc.dayOpen === x.key ? " on" : ""}" tabindex="0" role="button" aria-label="${dm(x.d)}: ${word(x.n, "כניסה", "כניסות")}" data-day="${x.key}" data-tip="${dm(x.d)}: ${word(x.n, "כניסה", "כניסות")}${x.who.size ? ` · ${word(x.who.size, "אדם", "אנשים")}` : ""}">${x.n ? `<span class="ch-col" style="height:${(x.n / maxD) * 100}%"></span>` : ""}</div>`).join("")}</div>
    </div>
    <div class="ch-x">${days.map((x, i) => `<span>${days.length <= 10 || (days.length - 1 - i) % 5 === 0 ? dm(x.d) : ""}</span>`).join("")}</div>
    <div id="ch-day">${dayPanelHtml(siteAcc.dayOpen)}</div>
    <details class="ch-table"><summary>הצגה כטבלה</summary><div class="duty-table"><table><thead><tr><th>יום</th><th>כניסות</th><th>אנשים</th></tr></thead><tbody>
      ${days.slice().reverse().map((x) => `<tr><td>${dm(x.d)}</td><td>${x.n}</td><td>${x.who.size}</td></tr>`).join("")}</tbody></table></div></details>
  </div>`;
}
// ---------- views: who opened which video (admins left out) ----------
const fmtVDate = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "");
function renderViews(nameOf, isAdminPhone) {
  const el = document.getElementById("sa-views");
  if (!el) return;
  if (siteAcc.viewsMissing) {
    el.innerHTML = `<h2>צפיות בסרטונים</h2><p class="db-warning">כדי לראות מי פתח איזה סרטון, צריך להריץ ב-Supabase את <b dir="ltr">site_views.sql</b>. הרישום מתחיל מרגע ההרצה.</p>`;
    return;
  }
  const rows = siteAcc.views.filter((r) => !isAdminPhone(r.phone));
  const vids = new Map();
  for (const r of rows) {
    let v = vids.get(r.video_id);
    if (!v) vids.set(r.video_id, (v = { id: r.video_id, title: r.title || "", vdate: r.vdate, vtype: r.vtype, last: r.at, opens: 0, people: new Map() }));
    v.opens += r.hits || 1;
    const p = v.people.get(r.phone);
    if (p) p.n += r.hits || 1; else v.people.set(r.phone, { name: nameOf(r.phone) || r.name || fmtPhone(r.phone), last: r.at, n: r.hits || 1 });
  }
  const list = [...vids.values()].sort((a, b) => (b.vdate || "").localeCompare(a.vdate || "") || b.last.localeCompare(a.last));
  const label = (v) => (v.vtype === "hallel" ? "הלל" : v.title || "סרטון") + (v.vdate ? " · " + fmtVDate(v.vdate).slice(0, 5) : "");
  const top = [...list].sort((a, b) => b.people.size - a.people.size || b.opens - a.opens).slice(0, 10);
  const maxN = Math.max(1, ...top.map((v) => v.people.size));
  const word = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const q = (v) => esc([v.title, v.vtype === "hallel" ? "הלל" : "דרשה", fmtVDate(v.vdate), fmtVDate(v.vdate).slice(0, 5), ...[...v.people.values()].map((p) => p.name)].join(" ").toLowerCase());
  el.innerHTML = `<h2>צפיות בסרטונים</h2>
    <p class="adm-hint">מי פתח איזה סרטון באתר (לא כמה זמן צפה) · ${word(list.length, "סרטון", "סרטונים")}, ${word(new Set(rows.map((r) => r.phone)).size, "אדם", "אנשים")} · בלי המנהלים</p>
    ${list.length ? `<h3>הסרטונים הנצפים ביותר (לפי מספר אנשים)</h3>
    <div class="ch-hbars">${top.map((v) => `<div class="ch-row" tabindex="0" data-tip="${esc(label(v))}: ${word(v.people.size, "אדם", "אנשים")}, ${word(v.opens, "פתיחה", "פתיחות")}">
      <span class="ch-lbl">${esc(label(v))}</span>
      <span class="ch-track"><span class="ch-bar" style="width:${Math.max(2, (v.people.size / maxN) * 92)}%"></span><span class="ch-val">${v.people.size}</span></span></div>`).join("")}</div>
    <input type="search" class="sa-search" id="sv-search" placeholder="🔍 חיפוש לפי תאריך (14/11), שם הסרטון או שם של אדם" value="${esc(siteAcc.vq)}">
    <div class="duty-table users-table"><table><thead><tr><th>תאריך</th><th>סרטון</th><th>אנשים</th><th>מי פתח</th></tr></thead><tbody>
    ${list.map((v) => `<tr data-vq="${q(v)}"><td class="sa-nw">${fmtVDate(v.vdate) || "—"}</td><td>${esc(v.vtype === "hallel" ? "הלל" : v.title)}</td><td>${v.people.size}</td>
      <td><details><summary>${word(v.people.size, "אדם", "אנשים")}</summary><ul class="sa-devs">${[...v.people.values()].sort((a, b) => b.last.localeCompare(a.last)).map((p) =>
        `<li><span class="sa-dev">${esc(p.name)}</span> · ${fmtWhen(p.last)}${p.n > 1 ? ` · ${p.n} פעמים` : ""}</li>`).join("")}</ul></details></td></tr>`).join("")}
    </tbody></table></div>` : `<p class="adm-hint">עוד אף אחד לא פתח סרטון מאז שהרישום התחיל.</p>`}`;
  viewsFilter();
}
function viewsFilter() {
  const v = (siteAcc.vq || "").trim().toLowerCase();
  // the search box lives in the views box; a person's name also finds every video they opened
  document.querySelectorAll("#sa-views tr[data-vq]").forEach((tr) => {
    tr.hidden = !!v && !tr.dataset.vq.includes(v);
    const d = tr.querySelector("details"); if (d) d.open = !!v && !tr.hidden; // while searching, the names show
  });
}
document.addEventListener("input", (e) => { if (e.target.id === "sv-search") { siteAcc.vq = e.target.value; viewsFilter(); } });

// the clicked day: each person who entered, how many times, and the videos they opened that day
function dayPanelHtml(key) {
  const x = key && siteAcc.days?.get(key);
  if (!x) return "";
  const dm = `${String(x.d.getDate()).padStart(2, "0")}/${String(x.d.getMonth() + 1).padStart(2, "0")}/${x.d.getFullYear()}`;
  const people = [...x.people.values()].sort((a, b) => a.first.localeCompare(b.first));
  return `<div class="ch-daybox"><div class="ch-dayhead"><b>${dm}</b> · ${people.length} ${people.length === 1 ? "אדם" : "אנשים"}
      <button class="link-btn" data-day-close aria-label="סגירה">✕</button></div>
    ${people.length ? `<ul class="ch-daylist">${people.map((p) => `<li><b>${esc(p.name)}</b>${p.entries ? ` · ${p.entries === 1 ? "כניסה אחת" : p.entries + " כניסות"} · מ-${new Date(p.first).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}` : ""}
      <div class="ch-dayvids">${p.vids.size ? [...p.vids].map(([t, n]) => `🎬 ${esc(t)}${n > 1 ? ` (${n})` : ""}`).join(" · ") : "לא פתח/ה סרטון"}</div></li>`).join("")}</ul>` : `<p class="adm-hint">אין כניסות ביום הזה.</p>`}</div>`;
}
document.addEventListener("click", (e) => {
  const slot = e.target.closest("#sa-report .ch-slot[data-day]"), close = e.target.closest("[data-day-close]");
  if (!slot && !close) return;
  siteAcc.dayOpen = slot && siteAcc.dayOpen !== slot.dataset.day ? slot.dataset.day : null;
  document.querySelectorAll("#sa-report .ch-slot").forEach((s) => s.classList.toggle("on", s.dataset.day === siteAcc.dayOpen));
  document.getElementById("ch-day").innerHTML = dayPanelHtml(siteAcc.dayOpen);
});
document.addEventListener("keydown", (e) => { const s = e.target.closest?.("#sa-report .ch-slot[data-day]"); if (s && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); s.click(); } });

// one tooltip for both charts: hover, keyboard focus or a tap
(function chartTip() {
  let tip = null;
  const show = (el, x, y) => {
    if (!tip) { tip = document.createElement("div"); tip.className = "ch-tip"; tip.setAttribute("role", "tooltip"); document.body.append(tip); }
    tip.textContent = el.dataset.tip; tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, Math.max(8, x - w / 2)) + "px";
    tip.style.top = Math.max(8, y - h - 12) + "px";
  };
  const hide = () => { if (tip) tip.hidden = true; };
  const at = (e) => e.target.closest?.("#sa-report [data-tip], #sa-views [data-tip]");
  document.addEventListener("pointerover", (e) => { const el = at(e); el ? show(el, e.clientX, e.clientY) : hide(); });
  document.addEventListener("pointermove", (e) => { const el = at(e); if (el) show(el, e.clientX, e.clientY); });
  document.addEventListener("focusin", (e) => { const el = at(e); if (el) { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top); } else hide(); });
  document.addEventListener("scroll", hide, { passive: true });
})();

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-sa-approve]");
  if (!b) return;
  // these devices are fine: the alert goes away (and comes back only for a device not seen yet)
  const p = personOf(b.dataset.saApprove);
  await saveSteps("אושר", () => memberRow(p, { devices_ok: [...siteAcc.ok.get(p.email).devices.keys()] }));
});
