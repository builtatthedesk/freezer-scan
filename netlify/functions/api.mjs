// Freezer list API. The whole list is one JSON blob ({ id: item }), updated with
// compare-and-swap on its etag so two phones scanning at once can't lose a write.
//   GET    /api/items          read key or write key -> { items, at, canWrite, frozen }
//   PUT    /api/items/:id      write key, body = item
//   DELETE /api/items/:id      write key
//   POST   /api/ids            write key, body { n } -> { ids } fresh label IDs
//   POST   /api/log            write key, body = scan-log entry (append-only)
//   GET    /api/share          write key -> { readKey } for the family-list link
//   GET    /api/config         write key -> { suggestUrl } photo helper to use instead of /api/suggest
//   POST   /api/suggest        write key, body { image } JPEG data URL -> { items: [{ name, count, date }] },
//                               suggested labels for the food in a photo (netlify/lib/label-ai.mjs)
// Storage bins (attic boxes): one JSON blob { id: bin }, photos as separate blobs.
//   GET    /api/bins                     read key -> { bins, canWrite }
//   PUT    /api/bins/:id                 write key, body { name, notes } (creates or renames)
//   DELETE /api/bins/:id                 write key, removes the bin and its photos
//   POST   /api/bins/:id/photos          write key, body { full, thumb } as JPEG data URLs
//   DELETE /api/bins/:id/photos/:pid     write key
//   GET    /api/photo/:id/:pid?size=thumb|full   read key -> image/jpeg
// Freezers (the list of freezers, so an empty one still shows): one JSON blob { name: { addedAt } }.
//   GET    /api/freezers                 read key -> { freezers, canWrite }
//   PUT    /api/freezers                 write key, body { name } adds it, { name, remove: true } takes it off
// Backup (public/backup.html; same file format as the offline edition):
//   GET    /api/backup                   write key -> everything except photo data
//   POST   /api/restore                  write key, body = a backup, merged in (see restore())
//   PUT    /api/restore-photo/:bin/:pid/full|thumb   write key, body { data } JPEG data URL, if missing here
// History (public/history.html): every change to a label, recorded on the server.
//   GET    /api/history                  read key -> { events (newest first), months, canWrite }
//   DELETE /api/history?before=YYYY-MM   write key, clears every month before it
// Filament spools (/api/spools/...): see netlify/lib/spools.mjs.
// Keys come from the READ_KEY / WRITE_KEY env vars and arrive in the x-key header.
// With DEMO=1 the key "demo" opens a separate sample list anyone may scan into;
// it is reset to the sample food whenever it is more than a day old.
import { getStore } from "@netlify/blobs";
import { suggestLabels, labelAiReady } from "../lib/label-ai.mjs";
import { spoolsApi } from "../lib/spools.mjs";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store" },
});

// An item as the pages write it: known fields only, all short strings.
const ITEM_FIELDS = ["text", "labelId", "printed", "shelf", "status", "inAt", "outAt", "firstSeen", "lastScan"];
function cleanItem(body){
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out = {};
  for (const k of ITEM_FIELDS) {
    const v = body[k];
    if (v == null) continue;
    if (typeof v !== "string" || v.length > 200) return null;
    out[k] = v;
  }
  if (!out.text || (out.status !== "in" && out.status !== "out")) return null;
  return out;
}
const readJson = (req) => req.json().catch(() => undefined);
const ID_RE = /^[\w.:-]{1,80}$/;

// Read-modify-write a JSON blob with compare-and-swap; fn returns a Response to stop early.
async function updateJson(store, key, fn){
  for (let i = 0; i < 8; i++) {
    const cur = await store.getWithMetadata(key, { type: "json" });
    if (cur && !cur.etag) return json(500, { error: "storage gave no version tag" });
    const data = (cur && cur.data) || {};
    const stop = fn(data);
    if (stop) return stop;
    const opts = cur ? { onlyIfMatch: cur.etag, metadata: cur.metadata } : { onlyIfNew: true };
    const res = await store.setJSON(key, data, opts);
    if (res.modified) return null;
  }
  return json(409, { error: "busy, try again" });
}

const MAX_PHOTOS = 30, MAX_PHOTO_BYTES = 1.5e6, MAX_THUMB_BYTES = 150e3;
function jpegFrom(dataUrl, max){
  const m = typeof dataUrl === "string" && dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > max || buf[0] !== 0xff || buf[1] !== 0xd8) return null;   // JPEG starts FF D8
  return buf;
}
async function dropPhotos(store, binId, pids){
  await Promise.all(pids.flatMap(pid => [store.delete(`photo/${binId}/${pid}/full`), store.delete(`photo/${binId}/${pid}/thumb`)]));
}

// Keys must survive the trip through a link (#w=...), so: letters, digits, _ and -,
// at least 16 long, and the two must differ.
function keyProblem(){
  const ok = (k) => typeof k === "string" && /^[\w-]{16,}$/.test(k);
  if (!ok(process.env.WRITE_KEY) || !ok(process.env.READ_KEY))
    return "WRITE_KEY and READ_KEY must each be at least 16 letters, numbers, _ or - (set them in Netlify or your .env file, then redeploy or restart).";
  if (process.env.WRITE_KEY === process.env.READ_KEY) return "WRITE_KEY and READ_KEY must be different.";
  return null;
}

// Web-made label IDs count from 5001 so they never meet the desktop label
// tool's own daily counter (001, 002, ...).
const WEB_ID_START = 5001, PHONE_ID_START = 7001;   // the offline edition numbers from 7001

function demoItems(){
  const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const yymmdd = (d) => d.slice(2).replace(/-/g, "");
  const rows = [
    ["Chicken thighs", 12, "Garage freezer"], ["Chicken thighs", 12, "Garage freezer"],
    ["Meatloaf", 40, "Kitchen freezer"], ["Beef stew", 95, "Basement freezer"],
    ["Blueberries", 200, "Kitchen freezer"], ["Pork chops", 3, "Garage freezer"],
    ["Pizza dough", 60, "Kitchen freezer"], ["Salmon fillets", 150, "Basement freezer"],
    ["Chicken soup", 25, "Basement freezer"], ["Ground beef", 7, "Garage freezer"],
  ];
  const items = {};
  rows.forEach(([text, age, shelf], i) => {
    const d = day(age), id = yymmdd(d) + "-" + String(i + 1).padStart(3, "0");
    const at = d + "T18:00:00.000Z";
    items[id] = { text, printed: d, labelId: id, shelf, status: "in", firstSeen: at, inAt: at, lastScan: at };
  });
  return items;
}

function demoBins(){
  const at = new Date().toISOString();
  const bins = {};
  [["Christmas 1", "Lights, extension cords"], ["Christmas 2", "Ornaments (glass, wrapped)"], ["Camping gear", "Tent, two sleeping bags, lantern"]]
    .forEach(([name, notes], i) => { bins["000000-" + (9001 + i)] = { name, notes, photos: [], createdAt: at, updatedAt: at }; });
  return bins;
}
async function readBins(store, demo){
  if (!demo) return (await store.get("bins", { type: "json" })) || {};
  const cur = await store.getWithMetadata("bins", { type: "json" });
  if (cur && Date.now() - Date.parse((cur.metadata && cur.metadata.seeded) || 0) < 864e5) return cur.data;
  const { blobs } = await store.list({ prefix: "photo/" });       // yesterday's demo photos go too
  for (const b of blobs) await store.delete(b.key);
  const bins = demoBins();
  await store.setJSON("bins", bins, { metadata: { seeded: new Date().toISOString() } });
  return bins;
}

// A freezer's name: what a LOC: label says, tidied the same way everywhere (60 letters).
const tidyFreezer = (v) => typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 60) : "";
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function cleanFreezers(f){
  const out = {};
  for (const [name, v] of Object.entries(f && typeof f === "object" && !Array.isArray(f) ? f : {})) {
    const n = tidyFreezer(name);
    if (!n || BAD_KEYS.has(n) || n !== name) continue;
    out[n] = { addedAt: v && typeof v.addedAt === "string" ? v.addedAt.slice(0, 40) : "" };
  }
  return out;
}
async function readFreezers(store, demo){
  if (demo) await readItems(store, demo);
  return cleanFreezers(await store.get("freezers", { type: "json" }));
}

async function readItems(store, demo){
  if (!demo) return (await store.get("items", { type: "json" })) || {};
  const cur = await store.getWithMetadata("items", { type: "json" });
  const fresh = cur && cur.metadata && Date.now() - Date.parse(cur.metadata.seeded || 0) < 864e5;
  if (fresh) return cur.data;
  const items = demoItems();
  await store.setJSON("items", items, { metadata: { seeded: new Date().toISOString() } });
  const { blobs } = await store.list({ prefix: "history/" });     // yesterday's demo history goes too
  for (const b of blobs) await store.delete(b.key);
  await store.delete("freezers");
  return items;
}

// ---------------------------------------------------------------- history
// Every change to a label is recorded here, on the server, so it can't be missed from
// any page or phone: one JSON blob per month, history/YYYY-MM = { events: [...] }.
// An event: { at, id, text, action: in|out|moved|renamed|edited|deleted, shelf, from, to, device }.
// The same rules live in offline/sw.js.
function historyEvents(id, old, now, at, device){
  const ev = (action, extra) => Object.assign({ at, id, text: (now || old).text, action, shelf: (now || old).shelf || "", device }, extra);
  if (!old && !now) return [];
  if (!now) return [ev("deleted")];
  if (!old) return [ev(now.status)];
  const out = [];
  if (old.status !== now.status) out.push(ev(now.status, (old.shelf || "") !== (now.shelf || "") ? { from: old.shelf || "" } : {}));
  else if ((old.shelf || "") !== (now.shelf || "")) out.push(ev("moved", { from: old.shelf || "", to: now.shelf || "" }));
  if (old.text !== now.text) out.push(ev("renamed", { from: old.text, to: now.text }));
  if ((old.printed || "") !== (now.printed || "")) out.push(ev("edited", { from: old.printed || "", to: now.printed || "" }));
  return out;
}
const monthOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: process.env.TZ_NAME || "UTC" }).slice(0, 7);
const DEMO_HISTORY_MAX = 500;      // the public demo's history is capped (it is wiped daily anyway)
// Adds events not already there; returns how many were added, or -1 if a month couldn't be written.
async function addHistory(store, events, demo){
  const byMonth = {};
  for (const e of events) (byMonth[monthOf(e.at)] = byMonth[monthOf(e.at)] || []).push(e);
  let added = 0;
  for (const [m, list] of Object.entries(byMonth)) {
    let n = 0;
    const stop = await updateJson(store, "history/" + m, (h) => {
      const have = new Set((h.events || []).map(e => e.at + "|" + e.id + "|" + e.action));
      const fresh = list.filter(e => { const k = e.at + "|" + e.id + "|" + e.action; return !have.has(k) && have.add(k); });
      if (demo && (h.events || []).length >= DEMO_HISTORY_MAX) fresh.length = 0;
      n = fresh.length;
      h.events = (h.events || []).concat(fresh);
    });
    if (stop) { console.error("history write failed", m, stop.status); return -1; }
    added += n;
  }
  return added;
}
async function readHistory(store){
  const { blobs } = await store.list({ prefix: "history/" });
  const months = blobs.map(b => b.key.slice(8)).filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
  const parts = await Promise.all(months.map(m => store.get("history/" + m, { type: "json" })));
  // m = the month it's filed under, so the page counts exactly what a clear would delete.
  const events = parts.flatMap((p, i) => ((p && p.events) || []).map(e => Object.assign({ m: months[i] }, e))).sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  return { months, events };
}
const deviceOf = (req) => ((req.headers.get("user-agent") || "").match(/\(([^)]+)\)/) || [, ""])[1].slice(0, 80);

// ---------------------------------------------------------------- backup / restore
// Same file and same merge as the offline edition (offline/sw.js), so a backup moves
// freely between the website, a self-hosted copy and a phone: nothing is deleted, each
// label keeps whichever copy was changed last (modAt, else its last scan; on a tie the
// copy already here stays), bins keep the newest edit and gain missing photos, and
// label counters never go backwards. Everything is checked before anything is saved.
function cleanBin(bin){
  if (!bin || typeof bin !== "object" || typeof bin.name !== "string") return null;
  const name = bin.name.replace(/\s+/g, " ").trim();
  if (!name || name.length > 80) return null;
  const str = (v) => typeof v === "string" ? v.slice(0, 40) : undefined;
  const photos = (Array.isArray(bin.photos) ? bin.photos : [])
    .filter(p => p && typeof p === "object" && ID_RE.test(p.id || ""))
    .map(p => ({ id: p.id, at: str(p.at) || "" })).slice(0, MAX_PHOTOS);
  // location must be listed here or a restore quietly strips it: backup exports it,
  // and on a merge the cleaned object replaces the stored bin when its updatedAt wins.
  const location = typeof bin.location === "string" ? bin.location.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  return { name, notes: typeof bin.notes === "string" ? bin.notes.slice(0, 2000) : "", photos, location,
           createdAt: str(bin.createdAt) || "", updatedAt: str(bin.updatedAt) || "" };
}
// History events from a backup file: known fields only, short strings, valid times.
const HIST_FIELDS = ["at", "id", "text", "action", "shelf", "from", "to", "device"];
function cleanHistory(list){
  if (!Array.isArray(list)) return [];
  return list.slice(0, 100000).flatMap((e) => {
    if (!e || typeof e !== "object" || !ID_RE.test(e.id || "") || typeof e.at !== "string" || isNaN(Date.parse(e.at))) return [];
    if (!["in", "out", "moved", "renamed", "edited", "deleted"].includes(e.action) || typeof e.text !== "string") return [];
    const out = {};
    for (const k of HIST_FIELDS) if (typeof e[k] === "string") out[k] = e[k].slice(0, 200);
    out.at = new Date(e.at).toISOString();          // one form, so it sorts, dedupes and files the same everywhere
    return [out];
  });
}
const stampOf = (it) => String((it && (it.modAt || it.lastScan)) || "");
async function restore(store, b){
  const inItems = [], inBins = [];
  for (const [id, raw] of Object.entries(b.items)) {
    const it = ID_RE.test(id) && cleanItem(raw);
    if (!it) continue;
    if (typeof raw.modAt === "string" && raw.modAt.length <= 40) it.modAt = raw.modAt;
    inItems.push([id, it]);
  }
  for (const [id, raw] of Object.entries(b.bins && typeof b.bins === "object" ? b.bins : {})) {
    const bin = ID_RE.test(id) && cleanBin(raw);
    if (bin) inBins.push([id, bin]);
  }
  let added = 0, updated = 0, binsAdded = 0;
  let stop = await updateJson(store, "items", (items) => {
    added = updated = 0;                                   // counted again if the write is retried
    for (const [id, it] of inItems) {
      if (!items[id]) { items[id] = it; added++; }
      else if (stampOf(it) > stampOf(items[id])) { items[id] = it; updated++; }
    }
  });
  if (stop) return stop;
  stop = await updateJson(store, "bins", (bins) => {
    binsAdded = 0;
    for (const [id, bin] of inBins) {
      const have = bins[id];
      if (!have) { binsAdded++; bins[id] = bin; continue; }
      const merged = Object.assign({}, String(bin.updatedAt) > String(have.updatedAt || "") ? bin : have);
      const ids = new Set((have.photos || []).map(p => p.id));
      merged.photos = (have.photos || []).concat(bin.photos.filter(p => !ids.has(p.id))).slice(0, MAX_PHOTOS);
      bins[id] = merged;
    }
  });
  if (stop) return stop;
  const inFreezers = cleanFreezers(b.freezers);
  if (Object.keys(inFreezers).length) {
    stop = await updateJson(store, "freezers", (f) => {
      const low = new Set(Object.keys(f).map(n => n.toLowerCase()));
      for (const [n, v] of Object.entries(inFreezers)) if (!low.has(n.toLowerCase())) { f[n] = v; low.add(n.toLowerCase()); }
    });
    if (stop) return stop;
  }
  // Only website counters (5001 up, below the offline edition's 7001) count: a phone's
  // label numbers never meet the website's, so its counters don't belong here.
  const days = Object.entries(b.ids && typeof b.ids === "object" ? b.ids : {})
    .filter(([day, n]) => /^\d{6}$/.test(day) && Number(n) > WEB_ID_START && Number(n) <= PHONE_ID_START);
  const ok = await Promise.all(days.map(async ([day, n]) => {
    for (let i = 0; i < 8; i++) {
      const cur = await store.getWithMetadata("ids/" + day, { type: "json" });
      if (cur && cur.data && cur.data.next >= Number(n)) return true;
      const res = await store.setJSON("ids/" + day, { next: Number(n) }, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
      if (res.modified) return true;
    }
    return false;
  }));
  if (ok.includes(false)) return json(409, { error: "busy, try again" });
  const events = cleanHistory(b.history);
  const history = events.length ? await addHistory(store, events) : 0;       // duplicates are skipped
  if (history < 0) return json(409, { error: "busy, try again (the labels were restored; restoring again adds the history)" });
  return json(200, { ok: true, added, updated, binsAdded, history });
}

export default async (req) => {
  const key = req.headers.get("x-key") || "";
  const problem = keyProblem();
  if (problem) return json(500, { error: "Setup problem: " + problem });
  const demo = process.env.DEMO === "1" && key === "demo";
  const canWrite = demo || (!!process.env.WRITE_KEY && key === process.env.WRITE_KEY);
  const canRead = canWrite || (!!process.env.READ_KEY && key === process.env.READ_KEY);
  if (!canRead) return json(401, { error: "This link is missing its key. Ask for the link again." });

  // FROZEN=1 marks a copy that is no longer the real list: it still shows what it has,
  // but nothing can change it, so an old bookmark can't quietly scan food into a list
  // nobody reads. The demo is exempt -- it is how anyone tries the app, and it resets daily.
  const frozen = !demo && !!process.env.FROZEN && !/^(0|false|no|off)$/i.test(process.env.FROZEN.trim());
  if (frozen && req.method !== "GET") {
    return json(403, { error: process.env.FROZEN_NOTE
      || "This copy is frozen and can't be changed. The live list moved — open your own link." });
  }

  const store = getStore({ name: demo ? "freezer-demo" : "freezer", consistency: "strong" });
  const path = new URL(req.url).pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  // Filament spools: their own store and code (netlify/lib/spools.mjs), same keys.
  if (path[0] === "spools") return spoolsApi(req, path.slice(1), { getStore, canWrite, demo });

  if (req.method === "GET" && path[0] === "items" && !path[1]) {
    const items = await readItems(store, demo);
    return json(200, { items, at: new Date().toISOString(), canWrite: canWrite && !frozen, frozen, demo });
  }
  if (req.method === "GET" && path[0] === "bins" && !path[1]) {
    return json(200, { bins: await readBins(store, demo), at: new Date().toISOString(), canWrite: canWrite && !frozen, frozen, demo });
  }
  if (req.method === "GET" && path[0] === "freezers" && !path[1]) {
    return json(200, { freezers: await readFreezers(store, demo), canWrite, demo });
  }
  if (req.method === "GET" && path[0] === "photo" && ID_RE.test(path[1] || "") && ID_RE.test(path[2] || "") && !path[3]) {
    const size = new URL(req.url).searchParams.get("size") === "full" ? "full" : "thumb";
    const buf = await store.get(`photo/${path[1]}/${path[2]}/${size}`, { type: "arrayBuffer" });
    if (!buf) return json(404, { error: "no such photo" });
    return new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable" } });
  }
  if (req.method === "GET" && path[0] === "history" && !path[1]) {
    if (demo) await readItems(store, demo);
    const { months, events } = await readHistory(store);
    return json(200, { events, months, canWrite: canWrite && !frozen, frozen, demo });
  }
  if (!canWrite) return json(403, { error: "This link can only view the list." });
  if (req.method === "DELETE" && path[0] === "history" && !path[1]) {
    if (demo) return json(403, { error: "Clearing history is turned off in the demo." });
    // Clear old history: ?before=YYYY-MM drops every month before it.
    const before = new URL(req.url).searchParams.get("before") || "";
    if (!/^\d{4}-\d{2}$/.test(before)) return json(400, { error: "Pick a month." });
    const { months } = await readHistory(store);
    const gone = months.filter(m => m < before);
    for (const m of gone) await store.delete("history/" + m);
    return json(200, { ok: true, deleted: gone });
  }

  if (req.method === "GET" && path[0] === "share") {
    if (demo) return json(200, { readKey: "demo" });
    return json(200, { readKey: process.env.READ_KEY });
  }

  if (path[0] === "items" && path[1] && /^[\w.:-]{1,80}$/.test(path[1]) && (req.method === "PUT" || req.method === "DELETE")) {
    const id = path[1];
    const body = req.method === "PUT" ? cleanItem(await readJson(req)) : null;
    if (req.method === "PUT" && !body) return json(400, { error: "bad item" });
    for (let i = 0; i < 8; i++) {
      const cur = await store.getWithMetadata("items", { type: "json" });
      const items = (cur && cur.data) || {};
      const old = items[id] || null;
      if (body) {
        body.modAt = new Date().toISOString();   // lets a restore tell which copy changed last
        if (demo && !items[id] && Object.keys(items).length >= 200) return json(400, { error: "The demo list is full." });
        items[id] = body;
      } else delete items[id];
      if (cur && !cur.etag) return json(500, { error: "storage gave no version tag" });
      const opts = cur ? { onlyIfMatch: cur.etag, metadata: cur.metadata } : { onlyIfNew: true };
      const res = await store.setJSON("items", items, opts);
      if (res.modified) {
        // The list is saved; a history hiccup must not fail the scan.
        await addHistory(store, historyEvents(id, old, body, (body && body.modAt) || new Date().toISOString(), deviceOf(req)), demo).catch(e => console.error("history", e));
        return json(200, { ok: true });
      }
    }
    return json(409, { error: "busy, try again" });
  }

  if (req.method === "PUT" && path[0] === "freezers" && !path[1]) {
    const b = await readJson(req);
    const name = tidyFreezer(b && b.name);
    if (!name || BAD_KEYS.has(name)) return json(400, { error: "A freezer needs a name (60 letters at most)." });
    if (demo) await readItems(store, demo);
    const stop = await updateJson(store, "freezers", (f) => {
      const same = Object.keys(f).find(n => n.toLowerCase() === name.toLowerCase());   // "garage freezer" = "Garage Freezer"
      if (b.remove) { if (same) delete f[same]; return; }
      if (same) return;
      if (demo && Object.keys(f).length >= 20) return json(400, { error: "The demo has enough freezers." });
      f[name] = { addedAt: new Date().toISOString() };
    });
    return stop || json(200, { ok: true, freezers: await readFreezers(store, demo) });
  }

  if (path[0] === "bins" && ID_RE.test(path[1] || "")) {
    const id = path[1], now = new Date().toISOString();
    if (demo) await readBins(store, demo);
    if (!path[2] && req.method === "PUT") {
      const b = await readJson(req);
      const name = b && typeof b.name === "string" ? b.name.replace(/\s+/g, " ").trim() : "";
      const notes = b && typeof b.notes === "string" ? b.notes.slice(0, 2000) : undefined;
      // Where the bin is right now (attic, garage, ...). Bins move, so this is just a
      // label on the bin, not a container of its own. "" clears it.
      const location = b && typeof b.location === "string" ? b.location.replace(/\s+/g, " ").trim().slice(0, 60) : undefined;
      if (!name || name.length > 80) return json(400, { error: "A bin needs a name (80 letters at most)." });
      const stop = await updateJson(store, "bins", (bins) => {
        if (demo && !bins[id] && Object.keys(bins).length >= 40) return json(400, { error: "The demo has enough bins." });
        const old = bins[id] || { notes: "", photos: [], createdAt: now };
        bins[id] = Object.assign({}, old, {
          name,
          notes: notes === undefined ? old.notes : notes,
          location: location === undefined ? (old.location || "") : location,
          updatedAt: now,
        });
      });
      return stop || json(200, { ok: true });
    }
    if (!path[2] && req.method === "DELETE") {
      let pids = [];
      const stop = await updateJson(store, "bins", (bins) => { pids = ((bins[id] || {}).photos || []).map(p => p.id); delete bins[id]; });
      if (stop) return stop;
      await dropPhotos(store, id, pids);
      return json(200, { ok: true });
    }
    if (path[2] === "photos" && !path[3] && req.method === "POST") {
      if (demo) return json(403, { error: "Photos are turned off in the demo. On your own copy, this is where the photo goes." });
      const b = await readJson(req);
      const full = jpegFrom(b && b.full, MAX_PHOTO_BYTES), thumb = jpegFrom(b && b.thumb, MAX_THUMB_BYTES);
      if (!full || !thumb) return json(400, { error: "That photo did not come through (JPEG, 1.5 MB at most)." });
      const pid = now.replace(/[^0-9]/g, "").slice(0, 14) + Math.random().toString(36).slice(2, 6);
      const cur = (await readBins(store, demo))[id];
      if (!cur) return json(404, { error: "No such bin. Make its label first." });
      if ((cur.photos || []).length >= MAX_PHOTOS) return json(400, { error: "This bin has as many photos as it can hold. Delete an old one first." });
      await store.set(`photo/${id}/${pid}/full`, full);
      await store.set(`photo/${id}/${pid}/thumb`, thumb);
      const stop = await updateJson(store, "bins", (bins) => {
        if (!bins[id]) return json(404, { error: "No such bin." });
        if ((bins[id].photos || []).length >= MAX_PHOTOS) return json(400, { error: "This bin has as many photos as it can hold. Delete an old one first." });
        bins[id].photos = [{ id: pid, at: now }].concat(bins[id].photos || []);
        bins[id].updatedAt = now;
      });
      if (stop) { await dropPhotos(store, id, [pid]); return stop; }
      return json(200, { ok: true, photo: { id: pid, at: now } });
    }
    if (path[2] === "photos" && ID_RE.test(path[3] || "") && req.method === "DELETE") {
      const pid = path[3];
      const stop = await updateJson(store, "bins", (bins) => {
        if (!bins[id]) return json(404, { error: "No such bin." });
        bins[id].photos = (bins[id].photos || []).filter(p => p.id !== pid);
      });
      if (stop) return stop;
      await dropPhotos(store, id, [pid]);
      return json(200, { ok: true });
    }
  }

  if (req.method === "GET" && path[0] === "config" && !path[1]) {
    // SUGGEST_URL: a photo helper the page calls directly (photo-helper/, e.g. behind
    // tailscale serve), used instead of /api/suggest when set.
    return json(200, { suggestUrl: demo ? null : (process.env.SUGGEST_URL || null) });
  }
  if (req.method === "POST" && path[0] === "suggest" && !path[1]) {
    if (!canWrite) return json(403, { error: "This link can only view the list." });
    if (demo) return json(403, { error: "Photo suggestions are turned off in the demo. On your own copy, set ANTHROPIC_API_KEY to turn them on." });
    if (!labelAiReady()) return json(501, { error: "Photo suggestions aren't set up on this copy (ANTHROPIC_API_KEY is missing)." });
    const b = await readJson(req);
    const img = jpegFrom(b && b.image, MAX_PHOTO_BYTES);
    if (!img) return json(400, { error: "That photo did not come through (JPEG, 1.5 MB at most)." });
    try {
      return json(200, { items: await suggestLabels(img.toString("base64")) });
    } catch (e) {
      console.error("suggest failed", e);
      return json(502, { error: "Couldn't read the photo just now. Try again, or type it in." });
    }
  }
  if (req.method === "POST" && path[0] === "ids") {
    const n = Math.max(1, Math.min(50, Number(((await readJson(req)) || {}).n) || 1));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ_NAME || "UTC" });
    const day = today.slice(2).replace(/-/g, "");
    for (let i = 0; i < 8; i++) {
      const cur = await store.getWithMetadata("ids/" + day, { type: "json" });
      const next = (cur && cur.data && cur.data.next) || WEB_ID_START;
      const opts = cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true };
      const res = await store.setJSON("ids/" + day, { next: next + n }, opts);
      if (res.modified) return json(200, { ids: Array.from({ length: n }, (_, k) => day + "-" + (next + k)), date: today });
    }
    return json(409, { error: "busy, try again" });
  }

  if (req.method === "GET" && path[0] === "backup" && !path[1]) {
    const [items, bins, freezers, { blobs }] = await Promise.all([readItems(store, demo), readBins(store, demo), readFreezers(store, false), store.list({ prefix: "ids/" })]);
    const ids = {};
    await Promise.all(blobs.map(async (b) => {
      const day = b.key.slice(4), c = /^\d{6}$/.test(day) && await store.get(b.key, { type: "json" });
      if (c && Number(c.next) > 0) ids[day] = Number(c.next);
    }));
    const { events: history } = await readHistory(store);
    return json(200, { app: "freezer-scan", kind: "backup", version: 1, at: new Date().toISOString(), items, bins, freezers, ids, history });
  }
  if (req.method === "POST" && path[0] === "restore" && !path[1]) {
    if (demo) return json(403, { error: "Restoring is turned off in the demo." });
    const b = await readJson(req);
    if (!b || b.app !== "freezer-scan" || !b.items || typeof b.items !== "object")
      return json(400, { error: "That file isn't a Freezer Scan backup." });
    return restore(store, b);
  }
  if (req.method === "PUT" && path[0] === "restore-photo" && ID_RE.test(path[1] || "") && ID_RE.test(path[2] || "") && (path[3] === "full" || path[3] === "thumb") && !path[4]) {
    if (demo) return json(403, { error: "Restoring is turned off in the demo." });
    const bins = await readBins(store, demo);
    if (!((bins[path[1]] || {}).photos || []).some(p => p.id === path[2])) return json(404, { error: "no such photo in this bin" });
    const buf = jpegFrom(((await readJson(req)) || {}).data, path[3] === "full" ? MAX_PHOTO_BYTES : MAX_THUMB_BYTES);
    if (!buf) return json(400, { error: "bad photo" });
    const k = `photo/${path[1]}/${path[2]}/${path[3]}`;
    if (await store.get(k, { type: "arrayBuffer" })) return json(200, { ok: true, added: false });
    await store.set(k, buf);
    return json(200, { ok: true, added: true });
  }

  if (req.method === "POST" && path[0] === "log") {
    if (demo) return json(200, { ok: true });
    const e = await readJson(req);
    if (!e || typeof e !== "object" || JSON.stringify(e).length > 2000) return json(400, { error: "bad log entry" });
    const id = new Date().toISOString().replace(/[^0-9]/g, "") + "-" + Math.random().toString(36).slice(2, 6);
    await getStore("scanlog").setJSON(id, e);
    return json(200, { ok: true });
  }
  return json(404, { error: "not found" });
};

export const config = { path: ["/api/*"] };
