# FairShare

A web app that helps student teams split a course milestone into clear tasks, share the work fairly by declared hours and skills, discuss tasks in place, and coordinate schedules without exposing private calendar titles.

## For ISE4133 reviewers (Final Release)

| | |
| --- | --- |
| Course | ISE4133 Software Engineering, Fall 2026 — Final Submission |
| Team ID | 3 |
| Team | Yerassyl Murat (architecture, backend, ML classifier), Kamchieva Sezim (frontend), Tursunbekova Suusar (database, calendar) |
| Version | Final (`FairShare_final.zip`, verified 11 Dec 2026) |
| Repository | https://github.com/yerassylmurat07/fairshare |
| Run locally | `npm ci && npm run build && npm start`, open http://localhost:3000, press **Open demo** |
| Architecture | [`docs/architecture.md`](docs/architecture.md) and [`docs/architecture.svg`](docs/architecture.svg) |
| ML evaluation | [`research/ml/README.md`](research/ml/README.md) and [`research/ml/evaluation.md`](research/ml/evaluation.md) |
| AI use | [`AI_USAGE.md`](AI_USAGE.md) |

Where to look first:

- Allocation algorithm & transactional approval: [`server/allocation.ts`](server/allocation.ts), [`server/allocations.ts`](server/allocations.ts)
- On-server skill classifier & offline training pipeline: [`server/skill-model.ts`](server/skill-model.ts), [`server/skill-head.json`](server/skill-head.json), [`research/ml/`](research/ml/)
- Task discussions & sandboxed file attachments: [`server/discussion.ts`](server/discussion.ts), [`src/features/TaskThread.tsx`](src/features/TaskThread.tsx)
- Private team calendar & `.ics` import: [`server/calendar.ts`](server/calendar.ts), [`server/ical.ts`](server/ical.ts), [`src/features/Calendar.tsx`](src/features/Calendar.tsx)
- Database schema (23 tables): [`server/schema.sql`](server/schema.sql)
- Sticky-note board, quick add & task page: [`src/features/Board.tsx`](src/features/Board.tsx), [`src/features/TaskDialog.tsx`](src/features/TaskDialog.tsx)

## Getting started

Requires Node.js 22.12 or later.

```bash
npm ci
npm run build
npm start
```

Open **http://localhost:3000** and select **Open demo**, or register your own team. Embedded PostgreSQL through PGlite automatically creates `.data/postgres`. Local startup requires no Docker, external API keys, or cloud account. Data survives restarts.

On first startup, the multilingual skill model (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, ~130 MB) downloads once into the local cache and loads in the background. While it loads (or if you start with `SKILL_MODEL=off npm start`), keyword rules handle suggestions immediately without blocking the UI.

For development:

```bash
npm run dev
```

Frontend: http://localhost:5173. API: http://localhost:3000.

## Implemented features

- **Auth & Teams**: Registration, login, logout, password change, HttpOnly sessions, and single-use 24-hour team invitations.
- **Sticky-Note Board & Quick Add**: Drag-and-drop columns, title-only quick add, and clear guidance when moving a task to Done without a recorded result.
- **On-Server Multilingual Skill Classifier**: Predicts required skill in EN/RU using frozen `MiniLM-L12-v2` (q8, single-item) embeddings and a logistic-regression head (`72.6%` held-out accuracy vs `40.5%` rules; TS/Python parity `< 2.5e-6`), with keyword fallback and `skill_feedback` logging for future retraining.
- **Fair Allocation**: Scarcest-skill ordering, planned/available ratio balancing across all projects, stretch "learning skill" fallback, transparent "Why" explanations, and row-locked single-transaction approval (`409 Conflict` on stale revisions).
- **Task Page & Discussions**: Per-task chat with `@mentions`, reactions, unread counts, sandboxed file attachments, description, and result box side by side.
- **Team Calendar & Privacy**: Personal timetable, Google Calendar link / `.ics` import, teammate busy blocks shown without event titles, and automatic team free slots.
- **Workload & My Tasks**: Weekly planned vs available hours across all of a member's projects.

## Verification

```bash
npm run typecheck
npm test
npm run build
```

All **25/25** automated server, allocation, auth, calendar, discussion, and ML parity tests pass on a clean install (`SKILL_MODEL=off npm test` runs fully offline in under 10 seconds). Retraining and evaluating the classifier is documented in [`research/ml/README.md`](research/ml/README.md).

## External PostgreSQL & production

When `DATABASE_URL` is set, the server automatically uses `pg` instead of embedded PGlite. For production hosting, set `NODE_ENV=production`, `ENABLE_DEMO=false`, and `APP_ORIGIN` to the exact HTTPS origin behind Nginx. See [`deploy/README.md`](deploy/README.md).

## Current limitations

- Moving cards on the board uses mouse or touch; keyboard users change status inside Task Settings.
- The classifier was trained on 266 titles (350 total + 17 real project titles), so Databases can overlap with Backend and high-level planning titles can default to "Any skill".
- Availability is entered per week and is not yet automatically reduced by calendar busy blocks.
- Playwright E2E scenarios were updated for the new task page layout and require `npx playwright install chromium` before running `npm run test:e2e`.
- Demo accounts (`suusar@fairshare.demo` / `sezim@fairshare.demo`, password `FairShare-demo-2026!`) are enabled only in local demo mode.
