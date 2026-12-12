# POS Pro development

- Use Node.js 22.19 or newer on a supported LTS line and the pnpm version pinned in the root package.
- Read [ARCHITECTURE.md](ARCHITECTURE.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), and [API_DOCUMENTATION.md](API_DOCUMENTATION.md) before changing cross-layer behavior.
- Navigation is the owner-chosen "Emerald Fresh" design (2026-12-13): dark green left sidebar with grouped accordion sub-menus expanding inline, slim contextual header, emerald primary on white content. This replaces the earlier top-navigation rule at the owner's explicit direction. Expose only working actions and enforce authorization in the API and database.
- Add forward, reviewed PostgreSQL migrations. Keep credentials out of source and browser builds. Use a non-owner database login at runtime.
- Keep money and quantity calculations exact. Financial changes require atomic postings, and corrections use recorded reversals.
- Run the milestone checks in [TESTING.md](TESTING.md) and record outcomes and limitations in [PROGRESS.md](PROGRESS.md).
- For Phase 9, use the [authoritative requirements](docs/PHASE_9_REQUIREMENTS.md) and maintain the [implementation checklist](docs/PHASE_9_CHECKLIST.md) as features are verified.
