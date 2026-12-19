# Staff management and monitoring (development only)

The patient QR portal and its retention policy are independent of these files.
Management is disabled unless `MANAGEMENT_ENABLED=1`; the desktop monitoring
outbox is disabled unless `LABSHIELD_MANAGEMENT_SYNC=1`. Do not enable either
against real laboratories yet.

Implemented locally: lab-scoped aggregate monitoring, a durable offline retry
outbox, cloud account creation with globally unique usernames, lab linking,
manual licence and payment records, and a workspace UI. The monitoring payload
contains counts only. The recent case list reads unexpired, already-uploaded
patient snapshots; agents see only explicitly assigned cases. Agent assignment
management is not yet implemented.

Still required before rollout:

- Select and validate a supported production authentication runtime. The
  current password implementation uses 310,000 PBKDF2 iterations; Cloudflare
  Workers' production runtime has a lower iteration cap. Node-based unit tests
  do not validate Workers' production limit. Do not reduce the work factor to
  make deployment succeed.
- Create and secure the initial platform owner account; apply and verify the
  database migration and route configuration in an isolated environment.
- Implement two-way desktop/cloud account synchronisation, existing-user
  migration, globally unique username conflicts, and permission revocation.
  `management-identity.mjs` is a read-only preflight; it does not scan labs,
  reserve names, migrate accounts, or automatically rename anyone. The sync
  design must persist a per-user UUID and never identify users by name alone.
- Implement comprehensive patient/workload detail views and agent assignment
  management, and test lab isolation end to end.
- Implement collector home-collection booking and immediate billing with
  optional payment, authoritative lab catalogue/prices, and durable,
  idempotent delivery into the local lab database. Collector policy and pricing
  helpers exist but are not connected to an API or a billing workflow.
- Implement and test signed licence distribution, the seven-day grace period
  and read-only enforcement in installed apps; licence records alone do not
  currently change an installation's behaviour.
- Measure performance on the intended runtime, test expiry and restore
  scenarios, and set up backups and operational monitoring.

The sample patient QR snapshot sync deliberately excludes older visits. This
must not be mistaken for a complete cloud copy of the lab's patient database.
