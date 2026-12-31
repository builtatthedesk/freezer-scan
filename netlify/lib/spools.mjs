// Filament spool inventory: a sibling of the freezer list with its own store ("spools",
// demo "spools-demo"), its own pages (spools.html, spool-scan.html, spool-history.html)
// and its own labels ("SPOOL: SP-0001", which carry no "ID:" so a freezer page can never
// take one for food). api.mjs hands every /api/spools/... request here; same keys.
//
//   GET  /api/spools                   read key -> { spools, settings, reorder, places, canWrite }
//   POST /api/spools/ids               write key, { brand, material, colour, hex, clear, netG, received, count }
//                                        -> { ids, spool } reserves numbers for new labels; nothing joins the list yet
//   POST /api/spools/scan-in           write key, { id, brand, material, ... } from a scanned label -> { spool, added }
//                                        (first scan of a label adds it to the shelf, like the freezer)
//   POST /api/spools/add               write key, { brand, material, colour, hex, clear, netG, received, count } -> { ids }
//   PUT  /api/spools/:id               write key, edit { brand, material, colour, hex, clear, netG, received, gramsLeft }  (clear = transparent/translucent)
//   POST /api/spools/:id/move          write key, { place, hours?, tempC?, bump? } (bump: move a spool already in that AMS slot / External to the shelf)
//   POST /api/spools/:id/remove        write key, takes a spool off by mistake-entry (kept in history)
//   POST /api/spools/use               write key, { spool | slot: "A1".."A4"|"Ext", grams, ref?, job? } -> { spool }
//                                      ref (e.g. job + plate) makes a retry safe: the same ref subtracts once.
//   PUT  /api/spools/settings          write key, { reorderBelowG?, drying?, ignore? }
//   GET  /api/spools/history           read key -> { events (newest first), months }
//   GET  /api/spools/backup            write key -> everything (nightly-backup.py saves it)
//
// Data: one blob "state" = { spools: { id: spool }, next, refs: { ref: at }, notified: [group] }
// (one blob, so a move and a use can never half-happen), "settings", and history/YYYY-MM.

export const PLACES = ["shelf", "outside", "dryer", "ams1", "ams2", "ams3", "ams4", "ext", "empty"];
export const PLACE_NAMES = { shelf: "Shelf", outside: "Outside shelf", dryer: "Dryer", ams1: "AMS 1", ams2: "AMS 2", ams3: "AMS 3", ams4: "AMS 4", ext: "External spool", empty: "Empty" };
const SINGLE = new Set(["ams1", "ams2", "ams3", "ams4", "ext"]);          // one spool at a time
const SLOT_ALIAS = { a1: "ams1", a2: "ams2", a3: "ams3", a4: "ams4", ext: "ext", external: "ext", ams1: "ams1", ams2: "ams2", ams3: "ams3", ams4: "ams4" };
const DEFAULT_SETTINGS = {
  reorderBelowG: 200,
  // Drying in the filament dryer: temperature and hours (min-max). Unlisted material: the page asks.
  drying: { PLA: { tempC: 50, minH: 4, maxH: 6 }, PETG: { tempC: 65, minH: 8, maxH: 8 } },
  ignore: [],                                                            // groups taken off the Reorder list
};
const SPOOL_ID_RE = /^SP-\d{4,6}$/;
const MAX_SPOOLS = 2000, DEMO_MAX = 200, REF_KEEP = 2000;

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});
const readJson = (req) => req.json().catch(() => undefined);
const tidy = (v, max) => typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
const hexOf = (v) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(v || "").trim()); return m ? "#" + m[1].toUpperCase() : ""; };
const dayOf = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : "";
const grams = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(Math.max(0, Math.min(10000, n)) * 10) / 10 : null; };
const colourOf = (s) => (s.colour || s.hex || "") + (s.clear ? " (clear)" : "");
const nameOf = (s) => [s.brand, colourOf(s), s.material].filter(Boolean).join(" ");
// Clear and solid of the same colour are separate groups; solid keys are unchanged.
export const groupOf = (s) => (s.material + "|" + (s.colour || s.hex) + (s.clear ? "|clear" : "")).toLowerCase();
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ_NAME || "UTC" });
const monthOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: process.env.TZ_NAME || "UTC" }).slice(0, 7);
const deviceOf = (req) => ((req.headers.get("user-agent") || "").match(/\(([^)]+)\)/) || [, ""])[1].slice(0, 80);

// Read-modify-write with compare-and-swap; fn returns a Response to stop early.
async function update(store, key, fn){
  for (let i = 0; i < 8; i++) {
    const cur = await store.getWithMetadata(key, { type: "json" });
    if (cur && !cur.etag) return json(500, { error: "storage gave no version tag" });
    const data = (cur && cur.data) || {};
    const stop = fn(data);
    if (stop) return stop;
    const res = await store.setJSON(key, data, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
    if (res.modified) return null;
    await new Promise(ok => setTimeout(ok, 10 + Math.random() * 40 * (i + 1)));   // someone else wrote: back off, then retry
  }
  return json(409, { error: "busy, try again" });
}

function demoState(){
  const d = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const s = (id, brand, material, colour, hex, left, place, recv) => ({ id, brand, material, colour, hex, netG: 1000, gramsLeft: left, place, placeAt: new Date().toISOString(), received: d(recv), createdAt: new Date().toISOString() });
  const list = [
    s("SP-0001", "Creality", "PETG", "Red", "#C8102E", 640, "ams1", 40),
    s("SP-0002", "Creality", "PETG", "Red", "#C8102E", 1000, "shelf", 30),
    s("SP-0003", "Creality", "PETG", "Red", "#C8102E", 1000, "shelf", 30),
    s("SP-0004", "Inland", "PLA", "White", "#FFFFFF", 150, "ams2", 60),
    s("SP-0005", "Inland", "PLA", "Black", "#161616", 820, "ext", 20),
    s("SP-0006", "Inland", "PLA", "Orange", "#F98C36", 1000, "shelf", 5),
  ];
  return { spools: Object.fromEntries(list.map(x => [x.id, x])), next: 7, refs: {}, notified: [], seededAt: new Date().toISOString() };
}

async function readState(store, demo){
  let st = await store.get("state", { type: "json" });
  if (demo && (!st || Date.now() - Date.parse(st.seededAt || 0) > 864e5)) {
    st = demoState();
    await store.setJSON("state", st);
    const { blobs } = await store.list({ prefix: "history/" });
    for (const b of blobs) await store.delete(b.key);
  }
  return st || { spools: {}, next: 1, refs: {}, notified: [] };
}
async function readSettings(store){
  const s = (await store.get("settings", { type: "json" })) || {};
  return { ...DEFAULT_SETTINGS, ...s, drying: { ...(s.drying || DEFAULT_SETTINGS.drying) }, ignore: s.ignore || [] };
}

// Reorder: a material + colour whose spools (not used up) hold less than the limit between them.
export function reorderList(spools, settings){
  const groups = {};
  for (const s of Object.values(spools)) {
    const g = groupOf(s);
    const r = groups[g] || (groups[g] = { group: g, material: s.material, colour: s.colour, hex: s.hex, clear: !!s.clear, brand: s.brand, gramsLeft: 0, spools: 0, newest: "" });
    if (s.place !== "empty") { r.gramsLeft += Number(s.gramsLeft) || 0; r.spools++; }
    if ((s.received || "") >= r.newest) { r.newest = s.received || ""; r.brand = s.brand; r.hex = s.hex || r.hex; }
  }
  const ignore = new Set(settings.ignore || []);
  return Object.values(groups).filter(r => r.gramsLeft < settings.reorderBelowG && !ignore.has(r.group))
    .map(r => ({ ...r, gramsLeft: Math.round(r.gramsLeft) })).sort((a, b) => a.gramsLeft - b.gramsLeft);
}

// Telegram, once per material + colour when it lands on the Reorder list (again only after
// it has left it). Needs TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID; quietly off without them.
async function notifyReorder(store, demo){
  if (demo || !process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) return;
  const settings = await readSettings(store);
  let fresh = [];
  await update(store, "state", (st) => {
    const now = reorderList(st.spools || {}, settings);
    const was = new Set(st.notified || []);
    fresh = now.filter(r => !was.has(r.group));
    st.notified = now.map(r => r.group);
    if (!fresh.length && st.notified.length === was.size) return json(200, {});   // nothing changed: skip the write
  });
  for (const r of fresh) {
    const text = `🧵 Reorder filament: ${colourOf(r)} ${r.material}` + (r.brand ? ` (${r.brand})` : "") +
                 ` — ${r.gramsLeft} g left` + (r.spools ? ` on ${r.spools} spool${r.spools === 1 ? "" : "s"}` : ", none left") + ".";
    try {
      await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text }), signal: AbortSignal.timeout(15000),
      });
    } catch (e) { console.error("telegram", e.message); }
  }
}

async function addHistory(store, events){
  const byMonth = {};
  for (const e of events) (byMonth[monthOf(e.at)] = byMonth[monthOf(e.at)] || []).push(e);
  for (const [m, list] of Object.entries(byMonth)) {
    const stop = await update(store, "history/" + m, (h) => { h.events = (h.events || []).concat(list); });
    if (stop) console.error("spool history not written", m, stop.status, JSON.stringify(list).slice(0, 300));
  }
}
// The Telegram check runs after the reply: a slow Telegram never holds up a scan or the print queue.
const reorderCheck = (store, demo) => { notifyReorder(store, demo).catch(e => console.error("reorder check", e)); };
async function readHistory(store){
  const { blobs } = await store.list({ prefix: "history/" });
  const months = blobs.map(b => b.key.slice(8)).filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
  const parts = await Promise.all(months.map(m => store.get("history/" + m, { type: "json" })));
  const events = parts.flatMap(p => (p && p.events) || []).sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  return { months, events };
}

function cleanFields(b, partial){
  const out = {};
  const brand = tidy(b.brand, 40), material = tidy(b.material, 30).toUpperCase(), colour = tidy(b.colour, 40);
  if (!partial || b.brand !== undefined) out.brand = brand;
  if (!partial || b.material !== undefined) { if (!material) return "Pick a material (PLA, PETG, ...)."; out.material = material; }
  if (!partial || b.colour !== undefined) out.colour = colour;
  if (!partial || b.hex !== undefined) out.hex = hexOf(b.hex);
  if (!partial || b.clear !== undefined) out.clear = b.clear === true;
  if (!partial || b.netG !== undefined) { const g = grams(b.netG ?? 1000); if (!g) return "Net weight must be more than 0 g."; out.netG = g; }
  if (!partial || b.received !== undefined) out.received = dayOf(b.received) || today();
  if (partial && b.gramsLeft !== undefined) { const g = grams(b.gramsLeft); if (g === null) return "Grams left must be a number."; out.gramsLeft = g; }
  if (!partial && !out.colour && !out.hex) return "Give a colour name or pick a colour.";
  for (const v of [out.brand, out.material, out.colour]) if (v && /^(SPOOL|LOC|CMD|BIN|ID|Printed):/i.test(v)) return "Names can't start with SPOOL:, LOC:, CMD:, BIN:, ID: or Printed:.";
  return out;
}

export async function spoolsApi(req, path, { getStore, canWrite, demo }){
  const store = getStore({ name: demo ? "spools-demo" : "spools", consistency: "strong" });
  const now = new Date().toISOString(), device = deviceOf(req);

  if (req.method === "GET" && !path[0]) {
    const [st, settings] = await Promise.all([readState(store, demo), readSettings(store)]);
    const spools = Object.values(st.spools).sort((a, b) => (a.received || "").localeCompare(b.received || "") || a.id.localeCompare(b.id));
    return json(200, { spools, settings, reorder: reorderList(st.spools, settings), places: PLACE_NAMES, at: now, canWrite, demo });
  }
  if (req.method === "GET" && path[0] === "history" && !path[1]) {
    if (demo) await readState(store, demo);
    return json(200, { ...(await readHistory(store)), canWrite, demo });
  }
  if (!canWrite) return json(403, { error: "This link can only view the list." });
  if (demo) await readState(store, demo);                 // reseeds a stale demo before writing to it

  if (req.method === "GET" && path[0] === "backup" && !path[1]) {
    const [st, settings, { events }] = await Promise.all([readState(store, false), readSettings(store), readHistory(store)]);
    return json(200, { app: "freezer-scan", kind: "spools-backup", version: 1, at: now, state: st, settings, history: events });
  }

  if (req.method === "PUT" && path[0] === "settings" && !path[1]) {
    const b = (await readJson(req)) || {};
    let bad = null;
    const stop = await update(store, "settings", (s) => {
      if (b.reorderBelowG !== undefined) { const g = grams(b.reorderBelowG); if (g === null) return (bad = json(400, { error: "Reorder limit must be a number of grams." })); s.reorderBelowG = g; }
      if (b.drying !== undefined) {
        if (!b.drying || typeof b.drying !== "object") return (bad = json(400, { error: "bad drying table" }));
        const d = {};
        for (const [k, v] of Object.entries(b.drying).slice(0, 60)) {
          const m = tidy(k, 30).toUpperCase(), t = Number(v && v.tempC), lo = Number(v && v.minH), hi = Number(v && (v.maxH ?? v.minH));
          if (!m || ["__PROTO__", "CONSTRUCTOR", "PROTOTYPE"].includes(m)) continue;
          if (!(t > 0 && t <= 120 && lo > 0 && hi >= lo && hi <= 72)) return (bad = json(400, { error: `Drying for ${m}: temperature 1-120 C, hours 1-72.` }));
          d[m] = { tempC: t, minH: lo, maxH: hi };
        }
        s.drying = d;
      }
      if (b.ignore !== undefined) s.ignore = (Array.isArray(b.ignore) ? b.ignore : []).filter(x => typeof x === "string").map(x => x.slice(0, 80)).slice(0, 200);
    });
    if (stop) return stop;
    reorderCheck(store, demo);
    return json(200, { ok: true, settings: await readSettings(store) });
  }

  if (req.method === "POST" && path[0] === "add" && !path[1]) {
    const b = (await readJson(req)) || {};
    const f = cleanFields(b, false);
    if (typeof f === "string") return json(400, { error: f });
    const n = Math.max(1, Math.min(24, Math.floor(Number(b.count) || 1)));
    let ids = [];
    const stop = await update(store, "state", (st) => {
      st.spools = st.spools || {};
      if (Object.keys(st.spools).length + n > (demo ? DEMO_MAX : MAX_SPOOLS)) return json(400, { error: "The list is full." });
      let next = st.next || 1;
      ids = [];
      for (let i = 0; i < n; i++) {
        let id; do { id = "SP-" + String(next++).padStart(4, "0"); } while (st.spools[id]);
        st.spools[id] = { id, ...f, gramsLeft: f.netG, place: "shelf", placeAt: now, createdAt: now, modAt: now };
        ids.push(id);
      }
      st.next = next;
    });
    if (stop) return stop;
    await addHistory(store, ids.map(id => ({ at: now, id, text: nameOf(f), action: "added", to: "shelf", grams: f.netG, device })));
    reorderCheck(store, demo);
    return json(200, { ok: true, ids });
  }

  // New labels: reserve numbers only. The label carries the details; the first scan adds it.
  if (req.method === "POST" && path[0] === "ids" && !path[1]) {
    const b = (await readJson(req)) || {};
    const f = cleanFields(b, false);
    if (typeof f === "string") return json(400, { error: f });
    // The label code is plain ASCII (scanners type nothing else): the details must survive that.
    const ascii = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^ -~]/g, "").trim();
    if (!ascii(f.material)) return json(400, { error: "Write the material in English letters (PLA, PETG, ...)." });
    if (!ascii(f.colour) && !f.hex) return json(400, { error: "Write the colour name in English letters, or pick a colour." });
    const n = Math.max(1, Math.min(24, Math.floor(Number(b.count) || 1)));
    let ids = [];
    const stop = await update(store, "state", (st) => {
      st.spools = st.spools || {};
      let next = st.next || 1;
      ids = [];
      for (let i = 0; i < n; i++) {
        let id; do { id = "SP-" + String(next++).padStart(4, "0"); } while (st.spools[id]);
        ids.push(id);
      }
      st.next = next;
    });
    if (stop) return stop;
    return json(200, { ok: true, ids, spool: f });
  }
  if (req.method === "POST" && path[0] === "scan-in" && !path[1]) {
    const b = (await readJson(req)) || {};
    const id = String(b.id || "").toUpperCase();
    if (!SPOOL_ID_RE.test(id)) return json(400, { error: "That isn't a spool number." });
    const f = cleanFields(b, false);
    if (typeof f === "string") return json(400, { error: "That label is missing something: " + f });
    let spool = null, added = false;
    const stop = await update(store, "state", (st) => {
      st.spools = st.spools || {};
      added = false;
      if (Object.hasOwn(st.spools, id)) { spool = st.spools[id]; return; }
      if (Object.keys(st.spools).length + 1 > (demo ? DEMO_MAX : MAX_SPOOLS)) return json(400, { error: "The list is full." });
      spool = st.spools[id] = { id, ...f, gramsLeft: f.netG, place: "shelf", placeAt: now, createdAt: now, modAt: now };
      st.next = Math.max(st.next || 1, Number(id.slice(3)) + 1);
      added = true;
    });
    if (stop) return stop;
    if (added) {
      await addHistory(store, [{ at: now, id, text: nameOf(f), action: "added", to: "shelf", grams: f.netG, device }]);
      reorderCheck(store, demo);
    }
    return json(200, { ok: true, spool, added });
  }

  if (req.method === "POST" && path[0] === "use" && !path[1]) {
    const b = (await readJson(req)) || {};
    const g = grams(b.grams);
    if (!g) return json(400, { error: "grams must be a number above 0" });
    const ref = tidy(b.ref, 120), job = tidy(b.job, 120);
    const slot = SLOT_ALIAS[String(b.slot || "").toLowerCase()];
    const spoolId = b.spool ? String(b.spool).trim().toUpperCase() : "";
    if (spoolId && !SPOOL_ID_RE.test(spoolId)) return json(400, { error: "A spool ID looks like SP-0001." });
    if (!spoolId && !slot) return json(400, { error: "Say which spool ({ spool: 'SP-0001' }) or which slot ({ slot: 'A1'..'A4' | 'Ext' })." });
    let out = null, dup = false, ev = null;
    const stop = await update(store, "state", (st) => {
      st.refs = st.refs || {};
      const spools = st.spools || {};
      // A ref already used: answer as before, even if the spool has moved since (a retry must never fail or subtract twice).
      if (ref && Object.hasOwn(st.refs, ref)) {
        const was = st.refs[ref], s = typeof was === "object" && Object.hasOwn(spools, was.id) ? spools[was.id] : null;
        dup = true; return json(200, { ok: true, duplicate: true, spool: s });
      }
      const s = spoolId ? (Object.hasOwn(spools, spoolId) ? spools[spoolId] : null) : Object.values(spools).find(x => x.place === slot);
      if (!s) return json(404, { error: spoolId ? "No such spool." : `Nothing is in ${PLACE_NAMES[slot]} on the inventory. Scan the spool into it first.` });
      const before = Number(s.gramsLeft) || 0;
      s.gramsLeft = Math.max(0, Math.round((before - g) * 10) / 10);
      s.modAt = now;
      if (ref) {
        st.refs[ref] = { at: now, id: s.id };
        const keys = Object.keys(st.refs), at = (k) => (st.refs[k] && st.refs[k].at) || st.refs[k] || "";
        if (keys.length > REF_KEEP) for (const k of keys.sort((a, c) => at(a) < at(c) ? -1 : 1).slice(0, keys.length - REF_KEEP)) delete st.refs[k];
      }
      out = s;
      ev = { at: now, id: s.id, text: nameOf(s), action: "used", grams: g, from: String(before), to: String(s.gramsLeft), shelf: s.place, ref, job, device };
    });
    if (dup) return stop;
    if (stop) return stop;
    await addHistory(store, [ev]);
    reorderCheck(store, demo);
    return json(200, { ok: true, duplicate: false, spool: out });
  }

  const id = path[0];
  if (!SPOOL_ID_RE.test(id || "")) return json(404, { error: "not found" });

  if (req.method === "PUT" && !path[1]) {
    const f = cleanFields((await readJson(req)) || {}, true);
    if (typeof f === "string") return json(400, { error: f });
    const events = [];
    const stop = await update(store, "state", (st) => {
      events.length = 0;                                     // a retried write starts over
      const s = Object.hasOwn(st.spools || {}, id) ? st.spools[id] : null;
      if (!s) return json(404, { error: "No such spool." });
      if (!(f.colour ?? s.colour) && !(f.hex ?? s.hex)) return json(400, { error: "Keep a colour name or a colour." });
      for (const [k, v] of Object.entries(f)) if (s[k] !== v) {
        events.push({ at: now, id, text: nameOf({ ...s, ...f }), action: k === "gramsLeft" ? "weighed" : "edited", field: k, from: String(s[k] ?? ""), to: String(v), shelf: s.place, device });
        s[k] = v;
      }
      s.modAt = now;
    });
    if (stop) return stop;
    if (events.length) await addHistory(store, events);
    reorderCheck(store, demo);
    return json(200, { ok: true });
  }

  if (req.method === "POST" && path[1] === "remove" && !path[2]) {
    let old = null;
    const stop = await update(store, "state", (st) => {
      old = (st.spools || {})[id]; if (!old) return json(404, { error: "No such spool." });
      delete st.spools[id];   // scanning its label later adds it again: a label in hand is real
    });
    if (stop) return stop;
    await addHistory(store, [{ at: now, id, text: nameOf(old), action: "removed", from: old.place, device }]);
    reorderCheck(store, demo);
    return json(200, { ok: true });
  }

  if (req.method === "POST" && path[1] === "move" && !path[2]) {
    const b = (await readJson(req)) || {};
    const place = String(b.place || "");
    if (!PLACES.includes(place)) return json(400, { error: "Unknown place." });
    const settings = await readSettings(store);
    const events = [];
    const stop = await update(store, "state", (st) => {
      events.length = 0;
      const s = (st.spools || {})[id];
      if (!s) return json(404, { error: "No such spool." });
      if (s.place === place && place !== "dryer") return json(200, { ok: true, same: true, spool: s });
      if (SINGLE.has(place)) {
        const other = Object.values(st.spools).find(x => x.id !== id && x.place === place);
        if (other && !b.bump) return json(409, { error: `${PLACE_NAMES[place]} already has ${other.id}.`, occupiedBy: other });
        if (other) {
          events.push({ at: now, id: other.id, text: nameOf(other), action: "moved", from: other.place, to: "shelf", device, note: `made room for ${id}` });
          Object.assign(other, { place: "shelf", placeAt: now, modAt: now }); delete other.dry;
        }
      }
      const ev = { at: now, id, text: nameOf(s), action: place === "empty" ? "emptied" : "moved", from: s.place, to: place, device };
      if (s.dry && s.place === "dryer") ev.dried = Math.round((Date.parse(now) - Date.parse(s.dry.start)) / 36e5 * 10) / 10;
      if (place === "dryer") {
        const rule = settings.drying[s.material];
        const hours = Number(b.hours) || (rule && rule.maxH), tempC = Number(b.tempC) || (rule && rule.tempC);
        if (!(hours > 0 && hours <= 72 && tempC > 0 && tempC <= 120))
          return json(400, { error: `How long and how hot for ${s.material}? It isn't in the drying table.`, needDrying: true });
        s.dry = { start: now, hours, tempC, minH: Number(b.minH) || (rule && rule.minH) || hours };
        ev.hours = hours; ev.tempC = tempC;
      } else delete s.dry;
      if (place === "empty") { ev.grams = s.gramsLeft; s.gramsLeft = 0; }
      Object.assign(s, { place, placeAt: now, modAt: now });
      events.push(ev);
    });
    if (stop && stop.status !== 200) return stop;
    if (stop) return stop;                                  // already there
    await addHistory(store, events);
    reorderCheck(store, demo);
    const st = await readState(store, false);
    return json(200, { ok: true, spool: st.spools[id], bumped: events.length > 1 ? events[0].id : null });
  }

  return json(404, { error: "not found" });
}
