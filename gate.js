// Entry to the community site with a Google account (site_members.sql). Whoever is approved goes straight in; anyone else
// fills in a name and a phone, and an admin approves the request in the "משתמשים" tab of the management site. There is no entry by phone number any more.
// Whoever has no e-mail gets a personal code from Uriya and types it here once (site_codes.sql; the admin makes it in "משתמשים").
// A device that was let in is remembered (localStorage "oh-access") and quietly checked again on every visit: whoever was
// removed is locked out on their next visit. Signing in on the management site counts here too (same Google session).
(() => {
  const KEY = "oh-access", OLD_PHONE = "oh-phone", BACK = "oh-admin-login", CODE = "oh-code"; // BACK = went to Google from this screen
  const URL_ = "https://pualpwrkztjzhgpaqudm.supabase.co", ANON = "sb_publishable_TFMMqLxLWHatd3lXYrUlTQ_aO7MvaQ9";
  const SDK = "/vendor/supabase-2.45.4.min.js"; // from this site, not a CDN: Safari's privacy protection may hide the address from other sites' scripts
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // the names of the admins to turn to
  async function adminNames() {
    try {
      const r = await fetch(URL_ + "/rest/v1/rpc/site_admin_names", {
        method: "POST", headers: { apikey: ANON, "Content-Type": "application/json", "Content-Profile": "or_hasharon_worship" }, body: "{}",
      });
      const names = r.ok ? await r.json() : null;
      if (Array.isArray(names) && names.length) return names;
    } catch {}
    return ["אוריה", "נעמי", "ליה"];
  }
  const andList = (a) => (a.length > 1 ? a.slice(0, -1).join(", ") + " ו" + a[a.length - 1] : a[0] || "");

  // Google's answer (#access_token=…) is read here, by the site itself, and handed to the library. When the library read
  // it alone, an iPhone with Safari's privacy protection came back signed out every time, in a loop (28.12.2026).
  const back = get(BACK) === "community"; // coming back from Google
  const answer = new URLSearchParams(location.hash.slice(1));
  // (also on a plain refresh of a screen that got stuck with the answer still in its address)
  const tokens = answer.get("access_token") && answer.get("refresh_token") ? { access_token: answer.get("access_token"), refresh_token: answer.get("refresh_token") } : null;
  const failed = /error_description=/.test(location.hash + location.search);
  if (back) set(BACK, null);
  if (tokens) history.replaceState(null, "", location.pathname + location.search); // no tokens in the address bar

  // ---------- the signed-in person ----------
  let client = null;
  const ready = new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = SDK; s.async = true;
    s.onload = () => { try { client = window.supabase.createClient(URL_, ANON, { db: { schema: "or_hasharon_worship" }, auth: { detectSessionInUrl: false } }); } catch {} resolve(client); };
    s.onerror = () => resolve(null);
    document.head.append(s);
  });
  // → { data, error }; used by app.js for the duty swap too
  window.ohRpc = async (fn, args = {}) => { const c = await ready; return c ? c.rpc(fn, args) : { data: null, error: { message: "offline" } }; };

  // → { status: "anon" | "none" | "pending" | "declined" | "approved", name, phone, admin, email, full } | null (offline / error)
  async function whoAmI(kind) {
    const c = await ready;
    if (!c) return null;
    try {
      let session, error;
      if (tokens && !tokens.used) { tokens.used = true; ({ data: { session }, error } = await c.auth.setSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token })); }
      else ({ data: { session }, error } = await c.auth.getSession());
      if (!session) {
        if (error) return null;
        if (!get(CODE)) return { status: "anon" };
        const r = await c.rpc("site_code_me", { p_code: get(CODE), p_kind: kind });
        if (r.error || r.data?.status === "busy") return null;
        if (r.data?.status === "approved") return { status: "approved", name: r.data.name, code: true };
        set(CODE, null); return { status: "anon" }; // the code was cancelled
      }
      const r = await c.rpc("site_me", { p_device: null, p_kind: kind });
      if (r.error) return null;
      return { ...r.data, email: session.user.email, full: session.user.user_metadata?.full_name || "" };
    } catch { return null; }
  }
  function letIn(me) {
    window.ohMe = me;
    set(KEY, me.admin ? "admin" : "member"); set(OLD_PHONE, null);
    document.documentElement.classList.remove("locked");
    document.getElementById("gate")?.remove();
    if (me.admin) requestsBadge(me.pending || 0);
  }

  // the site (app.js) reports an opened video: who watched what (admins aren't logged). A failure never bothers the viewer.
  window.ohLogView = async (v) => {
    if (!v?.id || get(KEY) !== "member" || window.ohMe?.code) return;
    try { await window.ohRpc("site_view_me", { p_video: v.id, p_title: v.type === "hallel" ? "הלל" : v.title || "", p_date: v.date || null, p_type: v.type || null, p_device: null }); } catch {}
  };

  const remembered = !back && !tokens && /^(member|admin)$/.test(get(KEY) || "");
  if (remembered) {
    // open straight away; the quiet check only closes the site for whoever is signed out or was taken off the list
    whoAmI("visit").then((me) => { if (!me) return; if (me.status === "approved") letIn(me); else { set(KEY, null); lock(me); } });
  } else {
    document.documentElement.classList.add("locked");
    whoAmI(back || tokens ? "login" : "visit").then((me) => {
      if (me?.status === "approved") letIn(me);
      else lock(me || { status: "offline" }, failed ? "הכניסה עם Google לא הושלמה. נסו שוב."
        : back && !tokens && me?.status === "anon" ? "הכניסה עם Google לא הושלמה. נסו שוב. אם זה חוזר, פתחו את האתר בלשונית רגילה ולא בגלישה פרטית." : "");
    });
  }

  // admins: the number of waiting requests, on the 'ניהול' link; it then opens the "משתמשים" tab there
  function requestsBadge(pending) {
    const add = () => {
      const ws = document.querySelector(".site-header .ws-link");
      if (!ws) return;
      ws.querySelector(".adm-count")?.remove();
      ws.href = "WorshipAndSound/" + (pending ? "#admin" : "");
      if (pending) ws.insertAdjacentHTML("beforeend", ` <span class="adm-count" aria-label="${pending} בקשות כניסה ממתינות">${pending}</span>`);
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", add) : add();
  }

  function lock(me, message = "") {
    document.documentElement.classList.add("locked");
    const show = () => {
      document.getElementById("gate")?.remove();
      const box = document.createElement("div");
      box.id = "gate"; box.setAttribute("role", "main");
      const who = me.email ? `<p class="gate-who">מחובר/ת עם <b dir="ltr">${esc(me.email)}</b> · <button class="gate-link" type="button" data-gate-switch>חשבון אחר</button></p>` : "";
      const body = {
        none: `<p class="gate-hint">כדי להיכנס לאתר צריך אישור. מלאו שם וטלפון ושלחו בקשה.</p>
          <label for="gate-name">שם מלא</label><input id="gate-name" name="name" required autocomplete="name" maxlength="80" value="${esc(me.full)}">
          <label for="gate-phone">מספר טלפון</label><input id="gate-phone" name="phone" type="tel" required inputmode="tel" autocomplete="tel" dir="ltr" placeholder="050-0000000" value="${esc(get(OLD_PHONE) || "")}">
          <button type="submit" class="btn">שליחת בקשה</button>`,
        pending: `<p class="gate-ok" role="status">✓ הבקשה נשלחה</p><p class="gate-hint">אחרי שהיא תאושר, האתר ייפתח כאן מעצמו.</p><button type="button" class="btn" data-gate-check>בדיקה אם אושרה</button>`,
        declined: `<p class="gate-hint" data-gate-admins>הבקשה לא אושרה.</p>`,
        offline: `<p class="gate-hint">אין חיבור כרגע.</p><button type="button" class="btn" data-gate-reload>ניסיון נוסף</button>`,
      }[me.status] || `<p class="gate-hint">נכנסים עם חשבון ה-Gmail שלכם. בפעם הראשונה ממלאים שם וטלפון, והבקשה עוברת לאישור.</p>
          <button type="button" class="btn" data-gate-google>כניסה עם Google</button>
          <div class="gate-code" hidden><p class="gate-hint"><b>אין לכם מייל?</b> בקשו קוד כניסה מאוריה סתוי.</p>
          <label for="gate-code">קוד כניסה</label><input id="gate-code" inputmode="numeric" autocomplete="one-time-code" maxlength="9" dir="ltr" placeholder="0000 0000">
          <button type="submit" class="btn gate-second">כניסה עם קוד</button></div>`;
      box.innerHTML = `<form class="gate-box" novalidate>
        <img src="/logo.png" alt="" class="gate-logo">
        <h1>קהילת אור השרון</h1>
        ${body}
        <p class="gate-err" role="alert"${message ? "" : " hidden"}>${esc(message)}</p>${who}
      </form>`;
      document.body.prepend(box);
      const err = box.querySelector(".gate-err"), fail = (t, el) => { err.textContent = t; err.hidden = false; el?.focus(); };
      const adm = box.querySelector("[data-gate-admins]");
      if (adm) adminNames().then((n) => { adm.textContent = `הבקשה לא אושרה. אם זו טעות, פנו לאדמין: ${andList(n)}.`; });
      const google = async () => {
        const c = await ready;
        if (!c) return fail("אין חיבור כרגע. נסו שוב בעוד רגע.");
        set(BACK, "community");
        const { error } = await c.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + "/", queryParams: { prompt: "select_account" } } });
        if (error) { set(BACK, null); fail("הכניסה עם Google לא הושלמה. נסו שוב."); }
      };
      box.addEventListener("click", async (e) => {
        if (e.target.closest("[data-gate-google]")) google();
        else if (e.target.closest("[data-gate-reload]")) location.reload();
        else if (e.target.closest("[data-gate-switch]")) { const c = await ready; await c?.auth.signOut({ scope: "local" }); google(); }
        else if (e.target.closest("[data-gate-check]")) recheck(true);
      });
      // entry with a code: shown only when the database knows it (site_codes.sql)
      const codes = box.querySelector(".gate-code");
      if (codes) window.ohRpc("site_code_me", { p_code: "", p_kind: "ask" }).then((r) => { if (!r.error && r.data) codes.hidden = false; }).catch(() => {});
      const enterCode = async () => {
        const i = box.querySelector("#gate-code"), btn = codes.querySelector("button"), code = i.value.replace(/\D/g, "");
        if (code.length !== 8) return fail("בקוד הכניסה יש 8 ספרות", i);
        btn.disabled = true; btn.textContent = "בודק…";
        const { data, error } = await window.ohRpc("site_code_me", { p_code: code, p_kind: "login" }).catch((x) => ({ error: x }));
        btn.disabled = false; btn.textContent = "כניסה עם קוד";
        if (error || !data) fail("אין חיבור כרגע. נסו שוב בעוד רגע.");
        else if (data.status === "approved") { set(CODE, code); letIn({ status: "approved", name: data.name, code: true }); }
        else if (data.status === "busy") fail("היו יותר מדי ניסיונות. נסו שוב בעוד שעה.", i);
        else fail("הקוד לא מוכר. בדקו אותו, או פנו לאוריה סתוי.", i);
      };
      const recheck = async (asked) => {
        const now = await whoAmI("login");
        if (!box.isConnected) return;
        if (now?.status === "approved") letIn(now);
        else if (now && now.status !== "pending") lock(now);
        else if (asked) fail(now ? "עוד לא אושרה. אפשר לנסות שוב מאוחר יותר." : "אין חיבור כרגע. נסו שוב בעוד רגע.");
      };
      if (me.status === "pending") {
        const again = () => { if (!box.isConnected) document.removeEventListener("visibilitychange", again); else if (!document.hidden) recheck(false); };
        document.addEventListener("visibilitychange", again);
        const t = setInterval(() => { if (!box.isConnected) clearInterval(t); else if (!document.hidden) recheck(false); }, 60000);
      }
      box.querySelector("form").addEventListener("submit", async (e) => {
        e.preventDefault();
        if (codes && !codes.hidden) return enterCode();
        if (me.status !== "none") return;
        const n = box.querySelector("#gate-name"), p = box.querySelector("#gate-phone"), btn = box.querySelector("[type=submit]");
        if (n.value.trim().length < 2) return fail("צריך למלא שם מלא", n);
        const digits = p.value.replace(/\D/g, "").replace(/^972/, "0");
        if (digits.length < 9 || digits.length > 12) return fail("מספר הטלפון לא נראה תקין", p);
        btn.disabled = true; btn.textContent = "שולח…";
        const { data, error } = await window.ohRpc("site_request", { p_name: n.value.trim(), p_phone: p.value });
        btn.disabled = false; btn.textContent = "שליחת בקשה";
        if (error) fail("הבקשה לא נשלחה. נסו שוב בעוד רגע.");
        else if (data.error) fail(data.error === "name" ? "צריך למלא שם מלא" : "מספר הטלפון לא נראה תקין", data.error === "name" ? n : p);
        else if (data.status === "approved") recheck(false);
        else lock({ ...me, status: data.status });
      });
      box.querySelector("#gate-name")?.focus();
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", show, { once: true }) : show();
  }
})();
