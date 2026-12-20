---
date: 2026-12-18 15:30
machine: DESKTOP-S0H1IF1
project: freezer-scan
status: partly done
next_step: Frank sticks SP-0010..0017 on the Inland bags and scans them in; Amazon orders (blue PETG etc.) still to import
---

# Spool backlog import: Micro Center receipt -> labels

## Done
- Live spool store is the self-hosted one on monitors2 (`/home/frank/freezer-scan`, app :8080, helper :8795,
  tailnet `https://monitors2.taila9159.ts.net:8443`). Keys = `WRITE_KEY` / `READ_KEY` in that `.env`; read on the
  server, never echoed.
- Already on the list before today (skipped): SP-0003/4/5 Eono clear PETG Milky White/Cyan/Magenta, SP-0007 Creality
  PETG White, SP-0009 Sunlu PLA+2.0 Pink. SP-0006 and SP-0008 not on the list (reserved, never scanned).
- Source: Micro Center Westbury in-store receipt 12/6/2026, ref 171-PO-10530615, pasted by Frank. Truncated
  "Tr..." line = True Green (Frank).
- Frank approved; reserved with `POST /api/spools/ids` (one call each, count 1), received 2026-12-06, 1000 g, no hex:

| ID | Brand | Material | Colour |
|---|---|---|---|
| SP-0010 | Inland | PLA+ | Gray |
| SP-0011 | Inland | PLA (cardboard spool) | True Green |
| SP-0012 | Inland | PLA+ | White |
| SP-0013 | Inland | PLA+ | Black |
| SP-0014 | Inland | PLA+ | Orange |
| SP-0015 | Inland | PLA+ | Yellow |
| SP-0016 | Inland | PLA+ | Red |
| SP-0017 | Inland | PLA+ | Blue |

- Printed all 8 on the Office QL-1110NWB (29x90) through the live `label.html#newspools=` page and the helper's
  `/print` (headless Playwright, key passed via env + localStorage, not in a URL). Helper answered "Printed" for each.
  Not physically checked by Claude.

## Sealed-bag practice (agreed with Frank)
Label goes on the outside of the vacuum bag and is scanned in (shelf, still sealed). On opening: move the label to
the reel or reprint it from spools.html (tap spool -> Reprint, same SP number), then scan -> Dryer.

## Not done / open
- **Gmail connector is signed in as henry.lost77@gmail.com**, not Frank — no order mail there, so no Amazon or
  Micro Center emails were searched. Amazon purchases (incl. the blue PETG Frank has in hand) not imported; Frank
  said he is importing it from Amazon himself, no label for it yet.
- If any of the 8 turns out opened/used up, just don't scan that label; the reserved number stays unused.
- Optional reusable import script (step 5 of the brief) not built.
- Report not committed: the checkout was on another session's branch `spool-nav-camera` with uncommitted work.

## Addendum: Amazon orders (same day)
- Claude in Chrome refuses amazon.com (policy block), so not browsed. Frank exported Amazon's order history CSV
  (`Order_History.csv`, 2228 rows); filtered by product name for filament since 2026-06. No filament orders cancelled.
- Eono 10-pack colours from the listing image Frank sent: opaque Black/Gray/Blue/Pink/Orange, translucent
  Black/Blue/Red/Yellow/Clear. Already in: SP-0003 Milky White = Translucent Clear, SP-0004 Cyan = Translucent Blue,
  SP-0005 Magenta = Translucent Red (Frank).
- Reserved and printed on Office (helper said "Printed" for each), received = order date, 1000 g, no hex:

| IDs | Item | Order |
|---|---|---|
| SP-0018..0022 | Eono PETG opaque Black, Gray, Blue, Pink, Orange | 112-8457823-3916221 (12/14) |
| SP-0023, 0024 | Eono PETG clear Black, Yellow | same |
| SP-0025..0027 | Creality PETG Black, Blue, Red (White = SP-0007) | 112-3688363-1493833 (12/14) |
| SP-0028..0031 | Elegoo Rapid PLA+ White x4 | 114-6059530-9949064 (12/15) |
| SP-0032 | Sunlu PLA Sky Blue | 112-6112361-9937826 (12/16) |
| SP-0033..0036 | Sunlu ABS Black, White, Blue, Red | 112-7314247-1350624 (12/17) |

- Skipped: Sunlu PLA+2.0 Pink (= SP-0009), Creality dryer box. **Not arrived:** Sunlu High Speed PETG Black 4-pack +
  White 4-pack, order 112-1746065-5960211 (2026-12-18, "Authorized", not shipped) — label when they arrive.
- SP-0010 (Inland Gray) reprinted twice on request (same number). By the time of the report SP-0014/0015 were scanned in.
- Frank said some rolls may already carry a label ("we'll just be doubling up"): a roll that already has an SP label
  should NOT get a second one scanned, or it shows twice.
- Printing helper: `scratchpad/print-spools.cjs` (Playwright against the live label page; GROUPS_FILE / ONLY env).
  Not in the repo.

## Gotchas
- `label.html#spools=` only reprints spools already on the list; reserved-but-unscanned need `#newspools=<json>`,
  one link per brand/material/colour.
- Helper `/print` needs the write key.

## Addendum 2: Inland PLA, received 2026-12-18 (later session, DESKTOP-S0H1IF1)
- Frank: all Inland PLA (not PLA+), received today, 1000 g; hex codes from his table.
- Reserved with `POST /api/spools/ids` (count per colour) and printed on Office (helper "Printed" for all 14;
  not physically checked by Claude):

| IDs | Colour | Hex |
|---|---|---|
| SP-0037..0042 | Black (3 x 2-pack) | #161616 |
| SP-0043..0046 | White (2 x 2-pack) | #FFFFFF |
| SP-0047 | Dark Brown | #5C3A21 |
| SP-0048 | Pink Marble | #E8B4C0 |
| SP-0049 | Egyptian Blue | #1034A6 |
| SP-0050 | Light Blue | #87CEEB |

- SSH to monitors2 from this PC: `ssh -i C:/dev/.ssh/monitors2 frank@100.93.14.101` (the tailnet name has no
  known_hosts entry; the IP does). The `.env` is in `~/freezer-scan`, not `~/freezer/freezer-scan`.
- Playwright for the print script: `PW_PATH=C:/dev/pac-bot/node_modules/playwright`.

## Addendum 3: Bambu Lab store order us805885564174729216 (shipped 2026-12-08, USPS)
- From the shipping email Frank pasted. Received date = ship date 12/08 (arrival date unknown). Hex = Bambu's
  published colour codes (from memory, not looked up). Server upper-cases material to "PLA BASIC".
- Reserved + printed on Office (helper "Printed" for all 6): SP-0051 Cyan (10603, spool), SP-0052 Cobalt Blue
  (10604, refill), SP-0053 Black (10101, spool), SP-0054 Jade White (10100, refill), SP-0055 Blue (10601, refill),
  SP-0056 Light Gray (10104, refill).

## Addendum 2026-12-19 21:05: reprint a scanned label (#22) LIVE
- Scan page "Print a copy of this label" = exact same code (box -> bag -> reel); camera opens on load on phones + "Type it in"; "New label from photo" top link; label page Scan them in + Next.
- Reviewer: camera race on auto-open (double stream / overlay after a scan) + copy accepting incomplete codes, fixed pre-merge.
- Deployed monitors2, backup `~/freezer-backups/public.bak.20261219-2105`; freezer 195 items, spools 20 unchanged.
- Rollback: restore that backup into ~/freezer/freezer-scan/public, revert #22, rebuild container.
- Office printer relay still session-started (pid from 12-15), startup task QL9100Bridge NOT installed.
