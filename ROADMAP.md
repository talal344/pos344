# Roadmap

| Phase | Scope | Completion gate |
| --- | --- | --- |
| 1. Foundation | Workspaces, PostgreSQL migrations, Supabase Auth, business onboarding, membership and permissions, dashboard, catalog, horizontal navigation, internal tabs, and seeded development | A verified account creates or opens an authorized business and can manage products according to its grants. A different tenant cannot read or change its records. |
| 2. Core POS | Receiving stock, cash checkout, sale history, receipts, stock movements, balanced ledger, contacts and additional tenders | Concurrent and repeated checkout requests preserve stock and produce one balanced posting per accepted sale. |
| 3. Inventory and purchases | Suppliers, purchase orders, Goods Received Notes, transfers, adjustments, counts, costing, batches, expiry and serials | Inventory reconciles to the movement ledger for all supported workflows. |
| 4. Accounting and reporting | Returns and reversals, closing, accounts payable and receivable, cash registers, financial statements and exports | All reports reconcile to posted entries and reversals. |
| 5. Offline synchronization | Cached authorized data, durable outbox, device policy, conflict handling, retry, restart and reconnection recovery | An authorized offline cash sale survives restart, retries safely, and displays the resulting receipt or reconciliation status. |
| 6. Windows | Electron, secure IPC, SQLite, printing, signed NSIS release and updates | Packaged builds start offline and signed releases pass installation and hardware tests. |
| 7. Android | Capacitor, SQLite, secure credential storage, scanning, Bluetooth printing, APK and AAB | Debug and signed release testing passes on supported devices. |
| 8. Commercial SaaS | Separate super admin surface, subscription and licensing enforcement, marketing and support | Entitlements, billing events and support access are verified across isolated tenants. |
| 9. Industry modules | Retail, pharmacy, restaurant, apparel, electronics, wholesale, services and HR | Each business mode has verified workflows and permission checks. |
| 10. Analytics and integrations | Forecasting, communication providers, custom reporting and integrations | Recommendations are labeled, sensitive operations remain approval-gated, and provider integrations are tested. |
| 11. Production readiness | Load and security review, backups and restore drills, deployment and hardware certification | The commercial acceptance checklist passes in a deployment with production-equivalent infrastructure. |

The first runnable web milestone implements the foundation and an exact-cash checkout slice. Core catalog work adds editable categories, brands, and units of measure. The browser outbox verifies the early restart and reconnection path. The remaining phase work and environment verification are tracked in [PROGRESS.md](PROGRESS.md).
