// Shared by the filament spool pages (spools.html, spool-scan.html, spool-history.html).
// Same key as the freezer pages: #w=<write key> or #k=<read key> in the link, else the
// write key this phone remembered from the freezer scanner ("fs.key").
window.SP = (() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const LS = { get(k){ try { return localStorage.getItem(k); } catch { return null; } },
               set(k, v){ try { localStorage.setItem(k, v); } catch {} } };
  const w = location.hash.match(/[#&]w=([\w-]+)/), r = location.hash.match(/[#&]k=([\w-]+)/);
  if (w && w[1] !== "demo") LS.set("fs.key", w[1]);       // the demo never replaces a real key
  const key = w ? w[1] : r ? r[1] : LS.get("fs.key");
  const keyHash = w ? "#w=" + w[1] : r ? "#k=" + r[1] : "";
  async function api(method, path, body){
    const res = await fetch("api/" + path, { method, headers: { "x-key": key || "", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error || "HTTP " + res.status), { status: res.status, body: j });
    return j;
  }
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NAMES = { shelf: "Shelf", outside: "Outside shelf", dryer: "Dryer", ams1: "AMS 1", ams2: "AMS 2", ams3: "AMS 3", ams4: "AMS 4", ext: "External spool", empty: "Empty" };
  const placeName = (p) => NAMES[p] || p;
  const fmtG = (g) => (Math.round(g) || 0).toLocaleString() + " g";
  const colourOf = (s) => (s.colour || s.hex || "") + (s.clear ? " (clear)" : "");
  const nameOf = (s) => [s.brand, colourOf(s), s.material].filter(Boolean).join(" ");
  const clock = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = (d) => { const t = new Date(); const tm = new Date(t); tm.setDate(t.getDate() + 1);
    return d.toDateString() === t.toDateString() ? "" : d.toDateString() === tm.toDateString() ? "tomorrow " : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + " "; };
  function whenDone(s){
    if (!s.dry) return "drying";
    const start = new Date(s.dry.start), end = new Date(+start + s.dry.hours * 36e5), early = new Date(+start + (s.dry.minH || s.dry.hours) * 36e5);
    const head = `${s.dry.tempC} °C, ${s.dry.minH && s.dry.minH < s.dry.hours ? s.dry.minH + "–" : ""}${s.dry.hours} h`;
    if (Date.now() >= +end) return `${head} · done since ${day(end)}${clock(end)}`;
    return `${head} · done ${s.dry.minH && s.dry.minH < s.dry.hours && Date.now() < +early ? day(early) + clock(early) + "–" : ""}${day(end)}${clock(end)}`;
  }
  const swatch = (hex, clear) => `<span class="sw" style="background:${/^#[0-9A-F]{6}$/i.test(hex || "") ? hex : "transparent"}"${hex ? "" : ' data-none="1"'}${clear ? ' data-clear="1" title="clear"' : ""}></span>`;
  function msg(t, err){ const m = $("msg"); if (!m) return; m.textContent = t; m.classList.toggle("err", !!err); }
  const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  // What a scanned code is: a spool, a freezer-page label (refused here), or something else.
  // Spool label code, one line so no freezer page splits it into food:
  //   SPOOL: SP-0003 | PETG | Sunlu | Cyan | #00BCD4 | 1000 | clear | 2026-12-15
  // (material | brand | colour | swatch | net g | clear or blank | date made). Older labels: "SPOOL: SP-0003".
  function parseCode(raw){
    const s = String(raw || "").replace(/\r\n?/g, "\n").trim();
    const m = s.match(/^SPOOL:\s*(SP-\d{4,6})\s*(?:\|([^\n]*))?$/i);
    if (m) {
      const out = { kind: "spool", id: m[1].toUpperCase() };
      if (m[2] != null) {
        const f = m[2].split("|").map(x => x.trim());
        if (f.length !== 7 || !/^\d{4}-\d{2}-\d{2}$/.test(f[6])) return { kind: "partial", id: out.id };   // scan cut short
        out.info = { material: f[0] || "", brand: f[1] || "", colour: f[2] || "", hex: /^#[0-9A-F]{6}$/i.test(f[3] || "") ? f[3] : "",
                     netG: Number(f[4]) || 1000, clear: /^clear$/i.test(f[5] || ""), received: /^\d{4}-\d{2}-\d{2}$/.test(f[6] || "") ? f[6] : "" };
      }
      return out;
    }
    if (/(^|\n)\s*(LOC|CMD|BIN):|ID:\s*\d{6}-\d{3,}|ID:\d{6}-|Printed:\s*\d{4}-/i.test(s)) return { kind: "freezer", raw: s };
    return { kind: "unknown", raw: s };
  }
  return { $, LS, key, keyHash, canWriteKey: !!w || (!r && !!key), api, esc, placeName, fmtG, colourOf, nameOf, whenDone, swatch, msg, today, parseCode, NAMES };
})();
