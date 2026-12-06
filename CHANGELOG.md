# Changelog

## 0.1.0 development

- Establish the pnpm workspace, React web client, NestJS API and PostgreSQL migrations.
- Add Supabase identity, business onboarding, tenant-scoped roles, dashboard, product management and local demo data.
- Add opening stock, exact-cash checkout, receipt history and balanced accounting postings.
- Package the offline application shell and retain cash commands in a browser outbox until server acknowledgement.
- Add editable categories, brands, and units of measure to the product catalog. Writes use optimistic versions, tenant-scoped permissions, and audit logging.
