// Phones by name (site_phones), for the duty teams: loaded on the management site (WorshipAndSound) before admin-duty.js.
// The entry log and the views of the "משתמשים" tab (site-access.js) are kept in the same object.
const siteAcc = { loaded: false, phones: [], logs: [], ok: new Map(), err: "", views: [], viewsMissing: false, vq: "" };
const normPhone = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.startsWith("972") ? "0" + d.slice(3) : d; };
const fmtPhone = (p) => (/^05\d{8}$/.test(p) ? p.slice(0, 3) + "-" + p.slice(3) : p);
async function loadContacts() {
  const { data } = await sb.from("site_phones").select("phone, name").order("name");
  siteAcc.phones = data || [];
  siteAcc.loaded = true;
}
