# Backup and recovery

These are release targets. Validate them on the chosen Supabase plan and staging infrastructure before accepting production transactions.

| Item | Proposed target |
| --- | --- |
| Recovery point objective | 15 minutes using verified point-in-time recovery |
| Recovery time objective | 4 hours to restore and verify service |
| Database snapshots | Daily and before migrations |
| Offsite retention | 30 daily encrypted snapshots, subject to contractual retention |
| Restore exercise | Quarterly and after material infrastructure changes |

Set up provider backups and alert on failures. Store encrypted exports in a separately controlled destination and manage backup encryption and recovery access independently. Include Auth recovery, database schema and data, and external file storage in the recovery inventory. Keep production credentials out of exports distributed to individual businesses.

For an incident, record the cutoff time and preserve a snapshot of the source. Restore to an isolated environment. Verify schema versions, counts, Auth identity associations, membership and tenant policies, receipt numbering, idempotency, stock movements and balanced journal totals. Document both data loss and restoration duration. Reconcile sales pending on devices against accepted command IDs before routing users to the restored service. Obtain authorization for any production cutover and preserve the original database for incident review.

## Local restore drill

Run against isolated, seeded loopback databases using PostgreSQL client tools that support the server version. Set `DATABASE_MIGRATION_URL` and `DATABASE_URL` to the local application database. If Auth runs in a separate database, set `POS_RESTORE_AUTH_DATABASE_URL` to its local administrative connection. Set `POS_PG_TOOL_DIR` if `pg_dump` and `pg_restore` are installed outside your executable search path. The operator needs permission to create disposable databases on the local PostgreSQL server.

```bash
pnpm db:restore:drill
```

The drill takes a consistent logical snapshot of each source database. It restores archives into randomly named, empty databases, then compares migration checksums and record summaries including kitchen tickets, warranty claims and support histories. It checks receipt counters, stock balances, journal and tender reconciliation, tenant isolation under the restored runtime role, and restored membership links to Auth. For split Auth, run while the isolated test environment is idle so both snapshots cover the same records. The command removes the temporary databases and local archives after the drill.

## Hosted recovery acceptance

Verify scheduled backups, encrypted offsite retention, failure monitoring, and provider point-in-time recovery in staging. Time the restore, measure the recovered data cutoff, and verify a fresh login against the restored Auth service. Replay a prepared device queue and confirm each recovered sale has at most one receipt. Record the measured recovery targets and obtain production cutover approval separately. Include external file storage in the staging recovery exercise when in use.
