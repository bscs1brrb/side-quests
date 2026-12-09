# Side Quests 💗

Real-life side quests for two. One of you posts errands as quests on a live map; the other accepts them, does them, sends photo proof, and gets **MISSION PASSED** plus hearts when it's approved. Hearts buy rewards.

**Play it:** open the GitHub Pages link of this repo in Chrome on Android, then ⋮ → **Install app**.

## Features
- Live map of your real area (OpenStreetMap), quest pins, your GPS dot and distances
- Long-press the map or tap **New quest** to place a quest; the street name fills in automatically
- Partner's live location, only while that person's sharing switch is on (off by default)
- Accept → photo proof → approve → MISSION PASSED
- Chat on every quest
- Hearts, ranks (Rookie → Legend), rewards shop
- Notifications through ntfy
- Live sync between both phones
- Installable app (PWA), no app store

## 100% open source

| Part | Project | License |
|---|---|---|
| Map | MapLibre GL JS (bundled in ``) | BSD-3-Clause |
| Map tiles | OpenFreeMap, no API key | MIT · data © OpenStreetMap (ODbL) |
| Street names | Nominatim (OpenStreetMap) | GPL-2.0 · data ODbL |
| Backend | Supabase (bundled client in ``) | Apache-2.0 / MIT, can self-host |
| Notifications | ntfy | Apache-2.0 / GPL-2.0, can self-host |
| Fonts | Anton, Rubik (bundled) | SIL Open Font License |
| This app | plain HTML, CSS and JavaScript, no build step | MIT |

## Setup
1. Create a Supabase project and run `schema.sql` in its SQL Editor.
2. Authentication → Email: turn off **Confirm email**.
3. Put your Project URL and anon key in `config.js`. The anon key is public by design; the database rules in `schema.sql` protect the data.
4. Settings → Pages → deploy from the `main` branch.

## First run
1. Quest giver signs up → **I give the quests** → gets an invite code.
2. Player signs up → **Join with a code**.
3. Profile → **Subscribe in ntfy** for notifications. Optionally turn on location sharing.

## Run locally
Any static server works, e.g. `python -m http.server`, then open http://localhost:8000.
