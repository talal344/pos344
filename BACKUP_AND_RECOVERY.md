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

Supabase backup scheduling, encrypted offsite jobs, monitoring and a hosted restore drill remain pending.
