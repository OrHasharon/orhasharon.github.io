// The "ניהול" tab: who changed what and when, by subject. The lines are written by the database itself (audit_log.sql).
// Open to everyone on the allowed list for now (Uriya, 2026-12-25). The tab shows up once the audit_log table exists.
const LOG_VIEWS = [
  ["", "הכול"], ["signup", "שיבוצי הלל וסאונד"], ["setlist", "שירים לסשן"], ["songs", "מאגר השירים"], ["team", "הצוות וכלי נגינה"],
  ["users", "משתמשים"], ["sermon", "דרשות"], ["parasha", "פרשת השבוע"], ["supper", "סעודת האדון"], ["prayers", "בקשות תפילה"]];
const LOG_VERB = {
  "signup.add": "שיבוץ", "signup.remove": "הסרה מהשיבוץ", "signup.confirm": "אישור הגעה", "signup.decline": "סירוב",
  "setlist.add": "שיר נוסף לסשן", "setlist.remove": "שיר הוסר מהסשן", "setlist.order": "שינוי סדר", "setlist.change": "הערה",
  "songs.add": "הוספה למאגר", "songs.remove": "מחיקה מהמאגר", "songs.change": "עריכת שיר",
  "sermon.upload": "העלאת דרשה", "sermon.remove": "הסרת דרשה", "parasha.upload": "העלאת מצגת" };
const LOG_ACTION = { add: "הוספה", remove: "הסרה", change: "עדכון", upload: "העלאה", confirm: "אישור", decline: "סירוב", order: "שינוי סדר" };
const LOG_PAGE = 100;
const logState = { cat: "", q: "", rows: [], more: false, busy: false, error: false, run: 0 };

async function logReady() {
  const { error } = await sb.from("audit_log").select("id").limit(1);
  document.querySelector('[data-tab="manage"]').hidden = !!error;
}

async function loadLog(append = false) {
  const run = ++logState.run;
  logState.busy = true;
  let query = sb.from("audit_log").select("*").order("at", { ascending: false }).order("id", { ascending: false });
  if (logState.cat) query = query.eq("cat", logState.cat);
  const q = logState.q.replace(/[,()"\\%*]/g, " ").trim(); // these have a meaning in the server's filter
  if (q) query = query.or(["actor", "body", "detail"].map((c) => `${c}.ilike."%${q}%"`).join(","));
  const from = append ? logState.rows.length : 0;
  const { data, error } = await query.range(from, from + LOG_PAGE - 1);
  if (run !== logState.run) return; // a newer choice was made meanwhile
  logState.busy = false; logState.error = !!error;
  if (!error) { logState.rows = append ? logState.rows.concat(data) : data; logState.more = data.length === LOG_PAGE; }
  if (state.tab === "manage") drawLog();
}

const logDay = (at) => new Date(at).toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" }); // yyyy-mm-dd
const logTime = (at) => new Date(at).toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" });
function logDayName(day) {
  const [y, m, d] = day.split("-"), date = `${d}/${m}/${y}`;
  if (day === logDay(Date.now())) return `היום · ${date}`;
  if (day === logDay(Date.now() - 864e5)) return `אתמול · ${date}`;
  return `${new Date(day + "T12:00:00Z").toLocaleDateString("he-IL", { weekday: "long", timeZone: "UTC" })} · ${date}`;
}

// a re-import saves its songs one by one: four or more edits in a row by the same person are one line
function logGroups(rows) {
  const out = [];
  for (const r of rows) {
    const g = out[out.length - 1], last = g?.[g.length - 1];
    if (last && r.cat === "songs" && r.action === "change" && last.cat === "songs" && last.action === "change" && r.actor === last.actor
      && logDay(r.at) === logDay(last.at) && new Date(last.at) - new Date(r.at) < 6e4) g.push(r);
    else out.push([r]);
  }
  return out.flatMap((g) => g.length < 4 ? g : [{ ...g[0], body: `${g.length} שירים`, detail: g.map((x) => x.body).join(", ") }]);
}

function logLine(r) {
  const meeting = r.meeting_date ? `<span class="lg-meet">אסיפה ${r.meeting_date.split("-").reverse().slice(0, 2).join("/")}</span>` : "";
  const long = (r.detail || "").length > 90;
  const detail = !r.detail ? "" : long ? `<details class="lg-detail"><summary>פירוט</summary><p dir="auto">${esc(r.detail)}</p></details>` : `<p class="lg-detail" dir="auto">${esc(r.detail)}</p>`;
  const tone = { add: "good", upload: "good", confirm: "good", remove: "bad", decline: "bad" }[r.action] || "same";
  return `<li class="lg-row"><time datetime="${esc(r.at)}">${logTime(r.at)}</time>
    <div class="lg-main"><p class="lg-body"><span class="lg-verb lg-${tone}">${esc(LOG_VERB[r.cat + "." + r.action] || LOG_ACTION[r.action] || r.action)}</span> <bdi>${esc(listTitle(r.body))}</bdi> ${meeting}</p>${detail}</div>
    <span class="lg-who">${r.actor ? `<bdi>${esc(r.actor)}</bdi>` : "לא ידוע"}</span></li>`;
}

function drawLog() {
  const list = $("log-list");
  if (!list) return;
  document.querySelectorAll("[data-log-cat]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.logCat === logState.cat)));
  if (logState.error) { list.innerHTML = `<p class="status">טעינת הלוג נכשלה, נסו לרענן</p>`; return; }
  if (!logState.rows.length) { list.innerHTML = `<p class="status">${logState.busy ? "טוען…" : logState.q ? "לא נמצאו עדכונים לחיפוש הזה" : "אין עדיין עדכונים בנושא הזה"}</p>`; return; }
  let day = "", html = "";
  for (const r of logGroups(logState.rows)) {
    const d = logDay(r.at);
    if (d !== day) { html += `${day ? "</ul>" : ""}<h3 class="lg-day">${logDayName(d)}</h3><ul class="lg-list">`; day = d; }
    html += logLine(r);
  }
  list.innerHTML = html + "</ul>" + (logState.more ? `<button class="btn ghost" type="button" data-log-more>עדכונים קודמים</button>` : "");
}

function renderManage() {
  if (!$("log-list")) {
    $("manage").innerHTML = `<div class="team-section"><h2>עדכונים במערכת</h2>
      <div class="lg-views" role="group" aria-label="תצוגה לפי נושא">${LOG_VIEWS.map(([k, l]) => `<button type="button" class="history-btn" data-log-cat="${k}" aria-pressed="false">${l}</button>`).join("")}</div>
      <input class="lg-search" type="search" id="log-q" placeholder="חיפוש לפי שם, שיר או תפקיד" aria-label="חיפוש בעדכונים">
      <div id="log-list" aria-live="polite"></div></div>`;
  }
  logState.rows = []; logState.busy = true; drawLog();
  loadLog();
}

document.addEventListener("click", (e) => {
  const c = e.target.closest("[data-log-cat]");
  if (c) { logState.cat = c.dataset.logCat; logState.rows = []; logState.busy = true; drawLog(); loadLog(); return; }
  const m = e.target.closest("[data-log-more]");
  if (m) { m.disabled = true; loadLog(true); }
});
let logTimer;
document.addEventListener("input", (e) => {
  if (e.target.id !== "log-q") return;
  clearTimeout(logTimer);
  logTimer = setTimeout(() => { logState.q = e.target.value; loadLog(); }, 300);
});
