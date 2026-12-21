# PS Habits

Personal habit app: a daily nag list, a night-before planner, and streaks.

- Front end: static PWA in this folder, served by GitHub Pages.
- Back end: one Supabase Edge Function (`supabase/functions/habits`), called every 5 minutes by pg_cron to send pings.
- Rules (streaks, ping times): `supabase/functions/habits/logic.js`. Test with `node --test tests/logic.test.mjs`.
- When changing the front end, bump `?v=` in `index.html` and `sw.js`, plus `VERSION` in `sw.js`.
