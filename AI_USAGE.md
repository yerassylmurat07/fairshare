# AI usage

Team FairShare (ISE4133, Fall 2026): Yerassyl Murat, Tursunbekova Suusar, Kamchieva Sezim.

## Where we used AI

| Area | Tool | What it did | How we checked it |
| --- | --- | --- | --- |
| Product vision critique (M1) | Gemini, 20 Sep 2026 | Critiqued our initial vision and assumptions in M1. | Team discussion; each point was accepted, modified, or turned into a test. |
| Code review & verification support | Claude Code (Anthropic) | Used selectively as a coding and review helper: reviewing modules we wrote for edge cases, checking security/privacy invariants, and suggesting targeted fixes (e.g., diagnosing embedding batch-padding drift and refining validation copy). | Every change was reviewed and understood by the team and kept only after `npm run typecheck`, `npm test` (25/25), and peer cross-checks in the browser passed. |
| Skill classifier data & evaluation boilerplate | Claude Code (Anthropic) | Helped draft initial bilingual (EN/RU) task title candidates and evaluation helper scripts in `research/ml/`. | All 350 labels were reviewed and corrected by hand by the team; 17 real titles came from our own course boards; accuracy (`72.6%` vs `40.5%` rules) and TS/Python parity (`< 2.5e-6`) were verified independently. |
| Documentation & diagram polish | Claude Code & Gemini image tools | Assisted with light proofreading of reports and visual layout concepts for the architecture diagram. | Final SVG diagrams and every reported figure were hand-verified against the code and test outputs. |

## What AI did not do

- Product goals, system architecture, PostgreSQL schema, fair allocation logic, privacy rules, and core engineering work are our team's own work. AI served as a targeted helper and second pair of eyes for code review and verification—never replacing team understanding or testing.
- AI output is not used as user evidence.
- **No external AI API calls at runtime**: FairShare's skill classifier (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, Apache-2.0) runs locally inside the Node.js server; task titles and team data never leave the team's database.

## Verification record

Verified on 11 December 2026 from a clean extraction of `FairShare_final.zip`: `npm ci`, `npm run typecheck`, `npm test` (25/25 passed), `npm run build` succeeded, and full end-to-end demo + peer cross-checks passed.
