# Online management and collector pilot

The patient QR portal and its retention policy are independent of these files.
Management is enabled on the live Worker for explicitly linked labs. The local
test lab's connection is enabled in its database; other installations must be
linked before their management data can synchronize.

Implemented: lab-scoped aggregate monitoring, a durable offline retry
outbox, online account creation with globally unique usernames, lab linking,
manual licence and payment records, and a workspace UI. The monitoring payload
contains counts only. The recent case list reads unexpired, already-uploaded
patient snapshots; collectors and associates see only explicitly assigned cases.
Assignment management and the associate commission ledger are not yet implemented.

Staff accounts stay in the installed application. Online lab administrators,
collectors and associates have separate online accounts. Experimental staff
sync requires a separate `STAFF_SYNC_ENABLED=1` flag and must remain disabled
for this deployment; creating an online lab admin does not create a lab app ID.

An employee may have a separate collector login. Employee setup creates a new
zero-commission collector record automatically and saves a password hash as a
pending activation request; it does not attach an existing associate. The
provisioning path requires management sync and collector provisioning to be
enabled. Both are enabled for the local test lab. A pending request cannot sign
in; after activation its separate collector login can access the workspace.

The collector flow includes a collection fee entered for each visit,
catalogue publication, online billing, a retrying outbox and local booking
import. A collector can recover an uncertain bill after a page refresh using
its booking ID; the lookup is scoped to the same collector and lab. The fee is
separate from the lab's test prices.
Catalogue bundles are deliberately excluded until their pricing and report
assignment can be preserved correctly. The collector receipt does not
yet include a patient report QR code.

Still required before rollout:

- Validate full authentication, abuse controls, performance and recovery in a
  staged Worker before rollout. A standalone runtime test confirmed support
  for the configured scrypt parameters; production's D1 database has no
  management accounts, so experimental PBKDF2 accounts require recreation.
- Create and secure the initial platform owner account; provide an onboarding
  workflow for other labs and their administrators.
- Verify that staff-sync endpoints stay disabled and that online accounts are
  independently managed. Account editing uses a revision to reject conflicts.
- Implement comprehensive patient/workload detail views, associate linking,
  case assignment and the associate commission ledger; test lab isolation end
  to end.
- Complete collector account activation and synchronization, reconcile queued
  payments, support test bundles and add patient QR delivery. Validate the
  complete booking-to-lab workflow against real runtime and storage limits.
- Implement and test signed licence distribution, the seven-day grace period
  and read-only enforcement in installed apps; licence records alone do not
  currently change an installation's behaviour.
- Measure performance on the intended runtime, test expiry and restore
  scenarios, and set up backups and operational monitoring.

The sample patient QR snapshot sync deliberately excludes older visits. This
must not be mistaken for a complete cloud copy of the lab's patient database.
