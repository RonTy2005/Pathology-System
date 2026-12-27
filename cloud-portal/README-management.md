# Online management and collector pilot

With management enabled, the Worker links a lab automatically during authenticated
QR enrollment. New and existing installations use their own Cloud lab ID. A
business name is a display label only. The first configured bill profile replaces
the placeholder ID with that name. Re-enrollment preserves existing labels, lab
status and licence records. It creates no administrator accounts or licences.

## Licence rollout

1. Apply `management-schema.sql` to the management database. Configure the
   Worker secret `LICENSE_SIGNING_KEY` using the PKCS8 PEM matching
   `src/config/licensePublicKey.js`. Keep the private key out of source,
   installer assets and logs. Back it up securely before releasing clients.
2. Deploy the Worker and workspace first. Verify management is enabled and
   test pairing with a dedicated test installation. An updated server starts
   locked until it receives a signed licence. Older versions cannot enforce
   a desktop block. Issuing a plan starts requiring pairing for online access.
3. Release the app update. Each lab server uses its own QR identity. Match
   the installation ID in **Labs & licences**, select the plan and dates,
   save, then generate the 24-hour single-use code. Enter it in the local
   superadmin pairing screen. LAN clients use the server's licence. If the
   connection drops during pairing, select **Check licence** before replacing
   the code. A replacement invalidates any previous unused code.
4. Hybrid and Growth support online accounts. Set up a lab administrator
   under **Lab accounts** and enable **Online IDs** in Business
   Settings. Activate the new ID from the owner dashboard after it appears.
   Basic retains QR reports. Owner dashboard names do not change the lab's
   billing details.

The server checks every five minutes when connected. A block ends online
sessions immediately and takes effect on the server on its next successful
check. A disconnected server keeps the last verified licence. After the
expiry date in India, seven grace days precede read-only access to local
records and loss of online sign-in. Renewal requires a successful check.
The owner dashboard covers plans, dates, pairing and manual payments.
Lab teams manage cases from their own dashboards.

Staff accounts stay in the installed application. Online lab administrators,
collectors and associates have separate online accounts. Experimental staff
sync requires a separate `STAFF_SYNC_ENABLED=1` flag and must remain disabled
for this deployment; creating an online lab admin does not create a lab app ID.

An employee may have a separate collector login. Employee setup creates a new
zero-commission collector record automatically and saves a password hash as a
pending activation request; it does not attach an existing associate. The
provisioning path requires management sync and collector provisioning to be
enabled. A new lab starts with website sign-in off until the app synchronizes
its Online IDs setting. Pending requests retry automatically. User managers
can also select **Retry sync** in the employee directory if sync fails.

New online lab administrator, associate and collector accounts require
owner approval. The approval notification appears only on the website. The owner dashboard checks for requests on load, when
returning to the page and once a minute while visible. A request appears
after the installed server successfully submits an ID or the website creates
one. Repeated sync attempts reuse the same request. Activate it from the
notification or the lab account list. Deleting a pending ID removes its
request. Previously active accounts keep their status.

The collector flow includes a collection fee entered for each visit,
catalogue publication, online billing, a retrying outbox and local booking
import. A collector can recover an uncertain bill after a page refresh using
its booking ID; the lookup is scoped to the same collector and lab. The fee is
separate from the lab's test prices.
Catalogue bundles are deliberately excluded until their pricing and report
assignment can be preserved correctly. The collector receipt does not
yet include a patient report QR code.

Before production rollout, verify account isolation, credential recovery,
backup restoration, booking imports, payments and performance in staging.
Keep experimental staff sync disabled.

The sample patient QR snapshot sync deliberately excludes older visits. This
must not be mistaken for a complete cloud copy of the lab's patient database.

### Forever Free registration charges

Apply management-schema.sql before deploying the Worker. Issue Forever Free from Labs & licences and pair the installation. The plan includes Hybrid access without a fixed expiry. Set the platform-wide UPI or bank transfer instructions in Registration charges. Provide receiving details only.

One committed visit costs ₹1, independent of the number of tests. The meter uses the registration month in India time. A new visit by a returning patient counts again. Editing, deleting or reprinting does not change the count. Online bills count when created and their desktop imports are excluded. Offline counters sync at check-in. No patient details are included in the counters.

Installed administrators use Finance → Registration payments. They transfer funds separately and submit a reference. Review pending transfers in Labs & licences against the bank statement before confirming. Reject incorrect submissions so the lab can resubmit. Only confirmed fees and manual payments marked as registration fees settle charges, oldest first.

January charges are due at the end of February. An unpaid January balance makes the lab read-only on March 1. The monthly connection requirement is separate, with 30 days from a successful check plus seven days of grace. Admins can still submit payment references and check status while read-only. The installation must reconnect for confirmation or a block to take effect.
