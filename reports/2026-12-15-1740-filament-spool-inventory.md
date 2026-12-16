---
date: 2026-12-15 17:45
machine: DESKTOP-S0H1IF1
project: freezer-scan
status: done
next_step: Frank adds spools and tries the phone camera; print-queue switch-over in a 3D-box session
---

# Filament spool inventory (sibling of the freezer list)

## Done
- Spool inventory in freezer-scan on branch `spools` (1573c13 + reviewer fixes ee34096): own store `spools`/`spools-demo`, same keys.
- Pages: `spools.html` (add N spools, counts per material+colour, oldest first, grams, filters, Reorder, settings), `spool-scan.html` (camera / BT scanner / typed ID -> Shelf, Dryer, AMS 1-4, External, Empty; dryer done time; weigh), `spool-history.html` (CSV).
- Labels `SPOOL: SP-0001` via `label.html#spools=...`; freezer scanner refuses them, spool scanner refuses freezer labels.
- API for the print queue: `GET /api/spools`, `POST /api/spools/use` (by slot A1-A4/Ext or spool ID; `ref` = subtract once).
- Telegram ping once per colour landing on Reorder (<200 g, setting); needs bot token in the app `.env` at deploy.
- Nightly backup writes `spools-nightly-<date>.json` too.
- WebRelays page tile "Filament inventory": `C:\dev\webrelays` branch `filament-tile` (3262d93).
- Print-queue switch-over note: `C:\dev\print-queue` branch `spool-inventory-handoff` (16fd69a), HANDOFF section 4.
- Catalog: Dashboards line + filament aliases + next-step (file untracked on purpose).

## Changed
- `netlify/lib/spools.mjs` - new, spool API
- `netlify/functions/api.mjs` - routes /api/spools to it
- `public/spools.html`, `spool-scan.html`, `spool-history.html`, `spools-common.js`, `spools.css` - new
- `public/label.html` - spool label mode, SPOOL: name/brand guard
- `public/index.html` - refuses SPOOL: labels (parse, burst split, incomplete-wait)
- `selfhost/server.mjs` - noindex for the new pages; `selfhost/nightly-backup.py` - spools file
- `README.md`, `HANDOFF.md`

## Validation
- Local `server.mjs` (DEMO=1, throwaway data): curl API run (add 4-pack, slot conflict + bump, use by slot, duplicate ref, dryer table, unknown material asks, read key 403, demo isolated) -> all as expected.
- Playwright e2e with demo key (add, labels, scan by ID and keyboard scanner, AMS bump, dryer, weigh, freezer label refused on spool page, spool label refused on freezer page, history, read-key view-only) -> pass; only console error = the expected 409.
- Reviewer agent: 1 serious (prototype keys via `use`), 5 medium/minor -> fixed; re-tested (proto 400, retry-after-move duplicate, 15 parallel uses = 15 events, grams exact).
- Telegram logic with stubbed fetch -> one message per entry onto Reorder.
- nightly-backup.py against local server -> both files written.
- NOT run: anything on monitors2 (not deployed), real phone camera, real Telegram send.

## Open items
- Frank: OK to push 3 branches / PRs, and OK to go live on monitors2.
- Print queue switch-over is for a session on the 3D box (print-queue HANDOFF section 4).

## Deploy (same day, after Frank's "push it and deploy it")
- Pushed `spools`, `filament-tile`; PRs builtatthedesk/freezer-scan#17 (squash-merged `0fd6704`) and whateverdot/webrelays#12 (open: also carries unmerged planka-tile commits).
- print-queue has no GitHub remote: its handoff branch stays local.
- monitors2: backups (helper public, .env, freezer_data tgz), Telegram vars added to .env, `git pull` + compose up --build, helper public rsynced.
- Checks: freezer 187 items before and after; `/api/spools` OK on :8080 and helper :8795; read key 403; no key 401; slot `use` with empty store -> clear 404; Telegram env present in container; nightly backup wrote both files.
- WebRelays: only `www/index.html` copied (live matched planka-tile first); tile shows on :8300.
- Not checked: HTTPS tailnet names from this PC (its Tailscale was stuck "starting"); real phone camera; real Telegram message.

## Addendum 18:55: Fill from photo (PR #18, 263cb2b)
- Add form: photo of one spool's maker label -> brand/material/colour/hex/net g via helper `POST /spool-read` (claude -p on monitors2).
- Reviewer: 3 low findings (inf netG 502, non-dict reply on /suggest, stuck swatch on retake) fixed before merge.
- Deployed: helper.py + public copied to ~/freezer/freezer-scan, freezer-helper restarted, container rebuilt. Backups `~/freezer-backups/helper.py.bak.20261215-1855`, `public.bak.20261215-1855`.
- Live check: synthetic Kingroon label read correctly on monitors2; no key 401; freezer 187 items.
- Rollback: restore those two backups, `sudo systemctl restart freezer-helper`, revert #18.

## Addendum 19:45: clear tick box (#19), scan-to-add (#20), Office printer via desktop USB
- #19 transparent/clear flag (own reorder group, 💧 swatch, "clear" on label, photo reader ticks it). Deployed 19:08.
- Spool inventory cleared on Frank's request (2 spools + history; backup `~/freezer-backups/spools-before-clear-20261215.json`; settings + `next`=3 kept).
- #20: making labels only reserves numbers; label QR = `SPOOL: id | material | brand | colour | hex | netG | clear | date`; first scan adds (scan-in), always re-adds even after remove (Frank: a label in hand is real). Cut-off scans refused; 1.5 s pause for long codes. Deployed 19:44 (backup public.bak.20261215-1944). ID-only labels SP-0001/0002 can't scan in: reprint.
- Office QL-1110NWB: Wi-Fi wedges (on AP-252 at -66 dBm; pin to AP-251 failed to rejoin, pin removed). Now printed via this desktop: monitors2 `~/freezer/label-print/config.json` Office transport -> `net://100.125.209.39:9100` (backup config.json.bak-20261215-office-wifi), `ql9100bridge.py` over USB. ⚠️ Startup task `QL9100Bridge` NOT installed yet: Frank runs `C:\dev\label-print\install-bridge.ps1` as admin; until then the relay is a session-started process.
