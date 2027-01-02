// The "משתמשים" tab of the management site (admins only): everyone, in one table — who may enter the community site and what each person may do on the management site.
// (Until 2026-12-26 these were three lists: the phone entry list and "מנהלים" here, and the "משתמשים" tab of WorshipAndSound.)
// Behind it, by e-mail: site_members (entry + requests, site_members.sql), allowed_users (management site, admins, the linked team
// member) and duty_editors ("גישה לניהול", "תורניות", "אסיפות שבת", "דרשות", "לוגים"). Uses sb / esc / toast / user / state from ws.js, siteAcc from contacts.js.
// the roles: a list with check boxes, any of them together. None = the community site only; an admin has everything
// "גישה לניהול" alone opens "האסיפה הקרובה" and "ארכיון מצגות", always, so they are never listed as a role (Uriya, 27.12)
// three of them are one role with a choice inside it, צפיה or עריכה (Uriya, 27.12): [the key for עריכה, name, the key for צפיה]
const ROLES = [["admin", "מנהל/ת"], ["team", "צוות הלל וסאונד"], ["duty", "תורניות", "duty_view"], ["meetings", "אסיפות שבת", "meetings_view"], ["sermons_edit", "דרשות", "sermons"], ["slides", "שקופיות"], ["logs", "לוגים"]];
const EDIT_ROLES = ["next", "duty", "duty_view", "meetings", "meetings_view", "sermons_edit", "sermons", "slides", "logs"]; // kept in duty_editors.roles
const roleOf = (p) => (p.admin ? "admin" : ["team", ...EDIT_ROLES].filter((k) => p[k]).join(","));
// "גישה לניהול" ("next") = may enter the management site. A check box of its own in the table (Uriya, 26.12), not in the list of roles;
// any role brings it along, and taking it off takes the roles off too. The database gives it with every role by itself (has_role, site_members.sql)
const roleLabel = (v) => { const on = v.split(","); return ROLES.map(([k, l, view]) => on.includes(k) ? l + (view ? " (עריכה)" : "") : view && on.includes(view) ? `${l} (צפיה)` : "").filter(Boolean).join(", ") || (v ? "בלי תפקיד נוסף" : "אתר הקהילה בלבד"); };
// the choice of צפיה / עריכה is open also before the tick: choosing one ticks the role; a tick alone = צפיה
const rolePick = (cur, attr, who, open = false) => { const on = cur.split(","), adm = on.includes("admin"), set = rolePick.n = (rolePick.n || 0) + 1;
  return `<details class="u-roles"${open ? " open" : ""}><summary aria-label="התפקידים של ${who}: ${roleLabel(cur)}">${roleLabel(cur)}</summary><span class="u-roles-list">${ROLES.map(([k, l, view]) => {
    const off = adm && k !== "admin" ? " disabled" : "", edit = adm || on.includes(k), any = edit || (!!view && on.includes(view));
    const tick = `<label><input type="checkbox" ${attr} value="${view || k}"${view ? ` data-edit="${k}"` : ""}${any ? " checked" : ""}${off}> ${l}</label>`;
    const level = (key, name, yes) => `<label><input type="radio" name="u-level-${set}-${k}" ${attr.startsWith("name") ? "data-new-level" : attr} value="${key}"${yes ? " checked" : ""}${off}><span>${name}</span></label>`;
    return view ? `<span class="u-role-two">${tick}<span class="u-level" role="radiogroup" aria-label="${l}: צפיה או עריכה">${level(view, "צפיה", any && !edit)}${level(k, "עריכה", edit)}</span></span>` : tick;
  }).join("")}</span></details>`; };
const ppl = { list: [], pending: [], declined: [], members: [], codes: null, newCode: "", error: "", q: "" };

async function loadPeople() {
  const [al, ed, me, tm, cd] = await Promise.all([
    sb.from("allowed_users").select("*"), sb.from("duty_editors").select("*"),
    sb.from("site_members").select("*").order("asked_at"), sb.from("members").select("id, name, notes, active").order("name"),
    sb.from("site_codes").select("*").order("created_at", { ascending: false })]);
  ppl.codes = cd.error ? null : cd.data; // null until site_codes.sql runs: the section stays hidden
  const bad = al.error || ed.error || me.error || tm.error;
  ppl.error = bad ? bad.message : "";
  ppl.members = tm.data || [];
  const by = new Map();
  const row = (email) => { const k = email.toLowerCase(); if (!by.has(k)) by.set(k, { email: k, allowed: null, editor: null, member: null }); return by.get(k); };
  for (const a of al.data || []) row(a.email).allowed = a;
  for (const d of ed.data || []) row(d.email).editor = d;
  for (const m of me.data || []) if (m.status === "approved" || by.has(m.email)) row(m.email).member = m;
  ppl.pending = (me.data || []).filter((m) => m.status === "pending" && !by.has(m.email));
  ppl.declined = (me.data || []).filter((m) => m.status === "declined" && !by.has(m.email));
  ppl.list = [...by.values()].map((p) => {
    const link = ppl.members.find((m) => m.id === p.allowed?.member_id) || null, roles = p.editor?.roles || [];
    return { ...p, link, admin: !!p.allowed?.is_admin, team: !!p.allowed, ...Object.fromEntries(EDIT_ROLES.map((r) => [r, roles.includes(r)])),
      name: (link?.name || p.member?.name || p.allowed?.display_name || p.editor?.display_name || "").trim(),
      phone: normPhone(p.allowed?.phone || p.member?.phone || p.editor?.phone),
      addedBy: p.allowed?.added_by || p.member?.decided_by || "" };
  }).sort((a, b) => (b.admin - a.admin) || (b.team - a.team) || (a.name || a.email).localeCompare(b.name || b.email, "he"));
}
const personOf = (email) => ppl.list.find((p) => p.email === email);

// ---------- the table ----------
function renderPeople() {
  const el = document.getElementById("site-access");
  if (!el) return;
  const me = (user?.email || "").toLowerCase();
  if (ppl.error) { el.innerHTML = `<h2>משתמשים</h2><p class="db-warning">הרשימה לא נטענה: ${esc(ppl.error)}</p><button class="btn" data-p-refresh>ניסיון נוסף</button>`; return; }
  const q = (...x) => esc(x.join(" ").toLowerCase() + " " + x.map((v) => String(v || "").replace(/\D/g, "")).join(" "));
  const listName = (ph) => siteAcc.phones.find((c) => c.phone === ph)?.name;
  const tr = (p) => {
    const self = p.email === me, em = esc(p.email), who = esc(p.name || p.email);
    return `<tr data-q="${q(p.name, p.email, p.phone)}">
      <td data-l="שם"><input class="u-in" data-p-name="${em}" value="${esc(p.name)}" placeholder="שם" aria-label="שם"></td>
      <td data-l="מייל">${self ? `<span><bdi dir="ltr">${em}</bdi> (את/ה)</span>` : `<input class="u-in u-mail" type="email" dir="ltr" data-p-email="${em}" value="${em}" aria-label="המייל של ${who}">`}</td>
      <td data-l="טלפון"><input class="u-in u-phone" type="tel" dir="ltr" data-p-phone="${em}" value="${esc(fmtPhone(p.phone))}" placeholder="050-0000000" aria-label="הטלפון של ${who}"></td>
      <td data-l="גישה לניהול" class="u-acc"><input type="checkbox" data-p-access="${em}"${roleOf(p) ? " checked" : ""}${p.admin ? " disabled" : ""} aria-label="גישה לניהול: ${who}"></td>
      <td data-l="תפקידים">${self ? roleLabel("admin") : rolePick(roleOf(p), `data-p-role="${em}"`, who, ppl.roleOpen === p.email)}</td>
      <td data-l="נוסף ע״י">${p.addedBy ? `<bdi>${esc(personOf(p.addedBy.toLowerCase())?.name || p.addedBy)}</bdi>` : "—"}</td>
      <td class="u-act">${self ? "" : `<button class="link-btn" data-p-del="${em}" aria-label="הסרת ${who}">הסרה</button>`}</td></tr>`;
  };
  adminBadge(ppl.pending.length);
  // waiting requests: at the very top of the page, before the charts
  const req = document.getElementById("p-requests");
  req.hidden = !ppl.pending.length;
  req.innerHTML = ppl.pending.length ? `<div class="u-req" role="region" aria-label="בקשות כניסה"><h2>${ppl.pending.length === 1 ? "בקשת כניסה אחת ממתינה" : `${ppl.pending.length} בקשות כניסה ממתינות`} לאישור</h2><ul>${ppl.pending.map((m) => { const known = listName(m.phone); return `<li>
        <span><b>${esc(m.name)}</b> · <bdi dir="ltr">${esc(fmtPhone(m.phone))}</bdi> · <bdi dir="ltr">${esc(m.email)}</bdi> · ${fmtWhen(m.asked_at)}
        <small>${known ? `המספר מוכר מהרשימה הקודמת: ${esc(known)}` : "המספר לא היה ברשימה הקודמת"}</small></span>
        <span class="u-req-act"><button class="btn" data-p-yes="${esc(m.email)}">אישור</button> <button class="link-btn" data-p-no="${esc(m.email)}">דחייה</button></span></li>`; }).join("")}</ul></div>` : "";
  el.innerHTML = `<h2>משתמשים</h2>
    <h3>הוספת משתמש/ת</h3>
    <form class="add-user" id="p-add"><input name="name" required placeholder="שם" aria-label="שם"><input name="email" type="email" required dir="ltr" placeholder="name@gmail.com" aria-label="מייל"><input name="phone" type="tel" required dir="ltr" placeholder="050-0000000" aria-label="טלפון">
      <label class="u-acc-new"><input type="checkbox" name="role" value="next"> גישה לניהול</label>
      ${rolePick("", 'name="role"', "המשתמש/ת החדש/ה")}<button class="btn" type="submit">הוספה</button></form>
    ${ppl.pending.length ? "" : `<p class="adm-hint">אין בקשות כניסה שממתינות לאישור.</p>`}
    <input type="search" class="sa-search" id="p-search" placeholder="🔍 חיפוש לפי שם, מייל או טלפון" aria-label="חיפוש משתמשים" value="${esc(ppl.q)}">
    <div class="duty-table users-table"><table class="u-table"><thead><tr><th>שם</th><th>מייל</th><th>טלפון</th><th>גישה לניהול</th><th>תפקידים</th><th>נוסף ע״י</th><th>פעולות</th></tr></thead><tbody>
    ${ppl.list.map(tr).join("")}</tbody></table></div>
    ${ppl.declined.length ? `<h3>בקשות שנדחו</h3><ul class="adm-list">${ppl.declined.map((m) => `<li>${esc(m.name)} · <bdi dir="ltr">${esc(m.email)}</bdi> <button class="link-btn" data-p-yes="${esc(m.email)}">אישור בכל זאת</button> <button class="link-btn" data-p-forget="${esc(m.email)}">מחיקה</button></li>`).join("")}</ul>` : ""}
    ${codesHtml()}
    <p><button class="link-btn" data-p-refresh>רענון</button></p>
    <p class="adm-hint">כל מי שבטבלה נכנס/ת לאתר הקהילה עם Google. <b>גישה לניהול</b> = כניסה לאתר הניהול: "האסיפה הקרובה" (כולל עריכה של פרשת השבוע, סעודת האדון ובקשות התפילה) ו"ארכיון מצגות". התפקידים פותחים עוד לשוניות: <b>צוות הלל וסאונד</b> = שיבוץ, הצוות ושירים. <b>תורניות</b>, <b>אסיפות שבת</b>, <b>דרשות</b> ו<b>לוגים</b> = הלשונית באותו שם. בתורניות, באסיפות שבת ובדרשות בוחרים <b>צפיה</b> (רואים בלי לשנות) או <b>עריכה</b> (רואים ומשנים). מי שמסומן בדרשות, בצפיה או בעריכה, מופיע ברשימת הדוברים. <b>שקופיות</b> = להעביר מהטלפון את השקופיות במסך ההקרנה, בזמן ההקרנה. <b>מנהל/ת</b> = הכול, כולל הלשונית הזאת.</p>`;
  peopleFilter();
}
// whoever has no e-mail: a personal code, typed once on the entry screen (site_codes.sql)
const fmtCode = (c) => c.slice(0, 4) + " " + c.slice(4);
function codesHtml() {
  if (!ppl.codes) return "";
  return `<h3>קוד כניסה למי שאין מייל</h3>
    <form class="add-user" id="p-code"><input name="name" required placeholder="שם" aria-label="שם לקוד הכניסה"><input name="phone" type="tel" required dir="ltr" placeholder="050-0000000" aria-label="טלפון לקוד הכניסה"><button class="btn" type="submit">יצירת קוד</button></form>
    ${ppl.newCode ? `<p class="gate-ok" role="status">${ppl.newCode}</p>` : ""}
    ${ppl.codes.length ? `<ul class="adm-list">${ppl.codes.map((c) => `<li><b>${esc(c.name)}</b> · <bdi dir="ltr">${esc(fmtPhone(c.phone))}</bdi> · קוד <bdi dir="ltr"><b>${esc(fmtCode(c.code))}</b></bdi> · ${c.last_at ? "כניסה אחרונה " + fmtWhen(c.last_at) : "עוד לא נכנס/ה"} <button class="link-btn" data-p-uncode="${esc(c.code)}" aria-label="ביטול הקוד של ${esc(c.name)}">ביטול</button></li>`).join("")}</ul>` : `<p class="adm-hint">עוד אין קודים.</p>`}`;
}
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "p-code") return;
  e.preventDefault();
  const f = new FormData(e.target), name = f.get("name").trim(), b = e.target.querySelector("button");
  b.disabled = true;
  const { data, error } = await sb.rpc("site_code_new", { p_name: name, p_phone: f.get("phone") });
  b.disabled = false;
  if (error || data?.error) return toast(error ? "הקוד לא נוצר: " + error.message : data.error === "name" ? "צריך שם מלא" : "מספר הטלפון לא תקין");
  ppl.newCode = `הקוד של ${esc(name)}: <bdi dir="ltr">${esc(fmtCode(data.code))}</bdi>`;
  await refreshPeople();
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-p-uncode]"), c = b && ppl.codes?.find((x) => x.code === b.dataset.pUncode);
  if (!c || !confirm(`לבטל את הקוד של ${c.name}? הכניסה תיסגר בביקור הבא.`)) return;
  ppl.newCode = "";
  await saveSteps("הקוד בוטל", () => sb.from("site_codes").delete().eq("code", c.code));
});
// search: hides rows without a re-render, so typing keeps the focus
function peopleFilter() {
  const v = ppl.q.trim().toLowerCase(), d = v.replace(/\D/g, "");
  document.querySelectorAll("#site-access tr[data-q]").forEach((tr) => {
    tr.hidden = !!v && !(tr.dataset.q.includes(v) || (d.length >= 2 && tr.dataset.q.includes(d)));
  });
}
document.addEventListener("input", (e) => { if (e.target.id === "p-search") { ppl.q = e.target.value; peopleFilter(); } });
// one open role list at a time; a click elsewhere closes it
document.addEventListener("click", (e) => { document.querySelectorAll(".u-roles[open]").forEach((d) => { if (!d.contains(e.target) && e.target.isConnected) { d.open = false; ppl.roleOpen = null; } }); });

// ---------- saving ----------
const okMail = (v) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(v), okPhone = (v) => v.length >= 9 && v.length <= 12;
// runs the steps in order, stops at the first failure, then shows what is really saved
async function saveSteps(done, ...steps) {
  let error = null;
  for (const s of steps) { ({ error } = await s()); if (error) break; }
  toast(error ? (error.code === "23505" ? "השם או המייל הזה כבר ברשימה" : "השמירה נכשלה: " + error.message) : done);
  await refreshPeople();
  ppl.changed = true; // names, links and permissions: the other tabs read them again when opened (ws.js)
  return !error;
}
const memberRow = (p, patch = {}) => sb.from("site_members").upsert({ email: p.email, name: p.name || "", phone: p.phone || null, status: "approved",
  decided_at: p.member?.decided_at || new Date().toISOString(), decided_by: p.member?.decided_by || user.email, ...patch }, { onConflict: "email" });
// the phone also joins the contact list of the duty teams; a number that is there already stays as it is
const contactRow = async (phone, name) => { const r = await sb.from("site_phones").insert({ phone, name, added_by: user.email }); return r.error?.code === "23505" ? { error: null } : r; };

// one name for the user and the team member (Uriya, 2026-12-26): whoever is on the worship team is tied to the member with the same name,
// and a name that isn't on the team yet joins it (instruments and roles are filled in on the "הצוות" tab)
async function tieMember(email, name) {
  if (!name) return { error: null };
  let m = ppl.members.find((x) => x.name.trim() === name);
  if (m && ppl.list.some((p) => p.link?.id === m.id && p.email !== email)) return { error: null }; // that member is somebody else's
  if (!m) {
    const { data, error } = await sb.from("members").insert({ name, active: true }).select().single();
    if (error) return { error };
    m = data;
  } else if (!m.active) { const { error } = await sb.from("members").update({ active: true }).eq("id", m.id); if (error) return { error }; }
  return sb.from("allowed_users").update({ member_id: m.id }).eq("email", email);
}

// from one role to another: only what changes is written. Whoever loses a role still enters the community site
function setRole(p, role) {
  const want = role.split(","), admin = role === "admin", team = admin || want.includes("team"), roles = admin ? [] : EDIT_ROLES.filter((r) => want.includes(r));
  const steps = [() => memberRow(p)];
  if (team && !p.allowed) steps.push(() => sb.from("allowed_users").insert({ email: p.email, is_admin: admin, display_name: p.name || null, phone: p.phone || null }));
  else if (team && p.admin !== admin) steps.push(() => sb.from("allowed_users").update({ is_admin: admin }).eq("email", p.allowed.email));
  if (team && !p.link) steps.push(() => tieMember(p.allowed?.email || p.email, p.name));
  if (roles.length) steps.push(() => p.editor ? sb.from("duty_editors").update({ roles }).eq("email", p.editor.email)
    : sb.from("duty_editors").insert({ email: p.email, display_name: p.name || null, phone: p.phone || null, roles }));
  else if (p.editor) steps.push(() => sb.from("duty_editors").delete().eq("email", p.editor.email));
  if (!team && p.allowed) steps.push(() => sb.from("allowed_users").delete().eq("email", p.allowed.email));
  return steps;
}

document.addEventListener("change", async (e) => {
  const t = e.target, d = t.dataset || {};
  if (d.pAccess !== undefined) {
    const p = personOf(d.pAccess), who = p.name || p.email, had = roleOf(p).split(",").filter((r) => r && r !== "next").join(",");
    if (!t.checked && had && !confirm(`להסיר ל${who} את הגישה לניהול? יוסרו גם התפקידים: ${roleLabel(had)}.`)) { t.checked = true; return; }
    t.disabled = true;
    await saveSteps(`${who}: ${t.checked ? "יש גישה לניהול" : "אין גישה לניהול"}`, ...setRole(p, t.checked ? "next" : ""));
    document.querySelector(`[data-p-access="${CSS.escape(p.email)}"]`)?.focus();
  } else if (d.pRole !== undefined) {
    const p = personOf(d.pRole), was = roleOf(p), who = p.name || p.email, k = t.value;
    const row = ROLES.find((r) => r[2] && (r[0] === k || r[2] === k)); // a role with a choice inside: one of the two, never both
    const on = new Set(["team", ...EDIT_ROLES].filter((r) => p[r] && !row?.includes(r)));
    if (t.checked) on.add(k); else on.delete(k);
    const next = k === "admin" ? (t.checked ? "admin" : "team") : ["team", ...EDIT_ROLES].filter((r) => on.has(r)).join(",") || "next"; // the last role taken off: the access itself stays
    const ask = next === "admin" ? `לתת ל${who} הרשאת ניהול מלאה?`
      : was === "admin" ? `להסיר מ${who} את הרשאת הניהול? התפקיד "צוות הלל וסאונד" נשאר.`
      : k === "team" && !t.checked ? `${who} לא יראה/תראה יותר את הלשוניות שיבוץ, הצוות ושירים. להמשיך?` : "";
    if (ask && !confirm(ask)) { t.checked = !t.checked; return; }
    t.closest(".u-roles").querySelectorAll("input").forEach((i) => { i.disabled = true; });
    ppl.roleOpen = p.email; // the list stays open for the next tick
    await saveSteps(`${who}: ${roleLabel(next)}`, ...setRole(p, next));
    document.querySelector(`[data-p-role="${CSS.escape(p.email)}"][type="${t.type}"][value="${k}"]`)?.focus();
  } else if ((t.name === "role" || d.newLevel !== undefined) && t.closest("#p-add")) {
    // the form of a new person: an admin has everything
    const f = t.closest("#p-add"), acc = f.querySelector('.u-acc-new input'), box = f.querySelector(".u-roles"), all = [...box.querySelectorAll("input")];
    const two = t.closest(".u-role-two");
    if (two && two.contains(t)) { // the tick and the choice go together
      const tick = two.querySelector("[type=checkbox]"), [see, edit] = two.querySelectorAll("[type=radio]");
      if (t === tick) { see.checked = t.checked; edit.checked = false; } else tick.checked = true;
    }
    if (t.value === "admin") all.slice(1).forEach((i) => { i.checked = t.checked && !(i.type === "radio" && ROLES.some((r) => r[2] === i.value)); i.disabled = t.checked; });
    if (t === acc && !t.checked) all.forEach((i) => { i.checked = i.disabled = false; });
    else if (all.some((i) => i.checked)) acc.checked = true; // a role brings the access along
    box.querySelector("summary").textContent = roleLabel([acc, ...all].filter((i) => i.checked && !i.disabled).map((i) => i.value).join(","));
  } else if (d.pName !== undefined) {
    const p = personOf(d.pName), name = t.value.replace(/\s+/g, " ").trim();
    if (!name) { toast("צריך שם"); t.value = p.name; return; }
    if (name === p.name) return;
    // one name everywhere: the team member linked to this person is renamed too (team, sign-up, history)
    await saveSteps("השם נשמר",
      ...(p.link ? [() => sb.from("members").update({ name, updated_at: new Date().toISOString() }).eq("id", p.link.id)] : []),
      ...(p.allowed ? [() => sb.from("allowed_users").update({ display_name: name }).eq("email", p.allowed.email)] : []),
      ...(p.allowed && !p.link ? [() => tieMember(p.allowed.email, name)] : []),
      ...(p.editor ? [() => sb.from("duty_editors").update({ display_name: name }).eq("email", p.editor.email)] : []),
      () => memberRow(p, { name }));
  } else if (d.pPhone !== undefined) {
    const p = personOf(d.pPhone), phone = normPhone(t.value);
    if (!okPhone(phone)) { toast("מספר הטלפון לא תקין"); t.value = fmtPhone(p.phone); return; }
    await saveSteps("הטלפון נשמר",
      ...(p.allowed ? [() => sb.from("allowed_users").update({ phone }).eq("email", p.allowed.email)] : []),
      ...(p.editor ? [() => sb.from("duty_editors").update({ phone }).eq("email", p.editor.email)] : []),
      () => memberRow(p, { phone }), () => contactRow(phone, p.name));
  } else if (d.pEmail !== undefined) {
    const p = personOf(d.pEmail), email = t.value.trim().toLowerCase();
    if (email === p.email) return;
    if (!okMail(email)) { toast("כתובת המייל לא תקינה"); t.value = p.email; return; }
    if (personOf(email)) { toast("המייל הזה כבר ברשימה, אצל " + (personOf(email).name || email)); t.value = p.email; return; }
    await saveSteps("המייל עודכן",
      () => sb.from("site_members").delete().eq("email", email).neq("status", "approved"),   // that address's own waiting request, if any
      ...(p.allowed ? [() => sb.from("allowed_users").update({ email }).eq("email", p.allowed.email)] : []),
      ...(p.editor ? [() => sb.from("duty_editors").update({ email }).eq("email", p.editor.email)] : []),
      ...(p.member ? [() => sb.from("site_members").update({ email }).eq("email", p.email)] : [() => memberRow({ ...p, email })]));
  }
});

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-p-yes],[data-p-no],[data-p-del],[data-p-forget],[data-p-refresh]");
  if (!b) return;
  const d = b.dataset;
  if ("pRefresh" in d) return refreshPeople();
  if (d.pYes || d.pNo) {
    const mail = d.pYes || d.pNo, m = [...ppl.pending, ...ppl.declined].find((x) => x.email === mail);
    if (d.pNo && !confirm(`לדחות את הבקשה של ${m.name}?`)) return;
    b.disabled = true;
    await saveSteps(d.pYes ? `${m.name} אושר/ה ויכול/ה להיכנס` : "הבקשה נדחתה", async () => {
      const r = await sb.rpc("site_decide", { p_email: mail, p_yes: !!d.pYes });
      return { error: r.error || (r.data ? null : { message: "הבקשה כבר לא קיימת" }) };
    });
  } else if (d.pForget) await saveSteps("נמחק", () => sb.from("site_members").delete().eq("email", d.pForget));
  else if (d.pDel) {
    const p = personOf(d.pDel);
    if (!confirm(`להסיר את ${p.name || p.email}? הכניסה לאתר הקהילה ולאתר ניהול תיסגר. מספר הטלפון נשאר לתורניות.`)) return;
    await saveSteps("הוסר/ה",
      ...(p.editor ? [() => sb.from("duty_editors").delete().eq("email", p.editor.email)] : []),
      ...(p.allowed ? [() => sb.from("allowed_users").delete().eq("email", p.allowed.email)] : []),
      () => sb.from("site_members").delete().eq("email", p.email));
  }
});

document.addEventListener("submit", async (e) => {
  if (e.target.id !== "p-add") return;
  e.preventDefault();
  const f = new FormData(e.target), name = f.get("name").replace(/\s+/g, " ").trim(), phone = normPhone(f.get("phone"));
  if (!okPhone(phone)) { toast("מספר הטלפון לא תקין"); return; }
  const email = f.get("email").trim().toLowerCase();
  if (!okMail(email)) { toast("כתובת המייל לא תקינה"); return; }
  if (personOf(email)) { toast("המייל הזה כבר ברשימה"); return; }
  const p = { email, name, phone, allowed: null, editor: null, member: null }, role = f.getAll("role").join(",");
  await saveSteps(`${name} נוסף/ה`, () => contactRow(phone, name), ...setRole(p, role));
});

// ---------- the tab ----------
// opened by a click: reads everything again. A redraw while it is open (ws.js render) leaves it as it is, so nothing being typed is lost
async function openAdminTab() {
  if (ppl.shown) return;
  ppl.shown = true;
  if (!ppl.list.length) document.getElementById("site-access").innerHTML = `<p class="adm-hint">טוען…</p>`;
  await refreshPeople();
}
// the number of waiting requests, on the tab itself
function adminBadge(n) {
  const b = document.querySelector('[data-tab="admin"]');
  b.innerHTML = "משתמשים" + (n ? ` <span class="adm-count" aria-label="${n} בקשות כניסה ממתינות">${n}</span>` : "");
}
async function adminReady() {
  const { count } = await sb.from("site_members").select("email", { count: "exact", head: true }).eq("status", "pending");
  adminBadge(count || 0);
}
