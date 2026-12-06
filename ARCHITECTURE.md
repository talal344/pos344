# POS Pro architecture

POS Pro is a pnpm and Turborepo workspace. The React client presents one workspace across browsers and future installed clients. A NestJS REST API is the business boundary, Supabase Auth is the identity authority, and PostgreSQL is the system of record. The initial release surface is browser-based. Each future wrapper will package the same web build and supply platform storage, printing, and secure credential adapters.

## Identity and ownership

Supabase issues user sessions and verifies email. The API resolves the bearer token with Supabase and derives the acting user from its response. Business selection identifies the requested scope. PostgreSQL checks membership, persistent role assignments and permissions. The API uses a dedicated login role with no RLS bypass, scopes every business transaction to an authenticated user and a business, and uses composite foreign keys so related rows cannot cross businesses. Transaction-local context prevents pooled connections from carrying scope into a later request. Migration and seed privileges are separate from runtime privileges.

## Data and APIs

Feature modules own validation and application rules. SQL is parameterized through node-postgres so permission evaluation, locking, row-level security and transaction order are explicit. The catalog uses paginated queries and optimistic record versions. PostgreSQL uses precise decimal values for monetary quantities. Transport contracts carry decimals as strings. See [database schema](DATABASE_SCHEMA.md) and [API documentation](API_DOCUMENTATION.md).

## Checkout and synchronization

A sale has a client-generated command ID and a separate canonical receipt ID. The server owns pricing, stock validation, numbering, accounting, and final acceptance. It handles retries using a unique business-scoped command ID and rejects attempts to reuse an ID with a different payload. Sale, stock, payment and journal writes share one database transaction. A sync adapter must retain a command until an authenticated server acknowledgement, isolate local data by API origin and user or business scope, and keep rejected commands available for review. Device authorization and an offline lease are separate from transport retries. Each planned action is recorded in [the roadmap](ROADMAP.md).

## Interface

The shared interface uses a single horizontal menu, a quick-access strip, working tabs and a status bar. Module controls depend on server-granted permissions. Workspace state is keyed by identity and business context. Consult [the design system](DESIGN_SYSTEM.md) for interaction and styling patterns.
