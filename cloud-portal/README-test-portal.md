# Isolated online test portal

The fictional-data portal is at `https://labsheild-test.nexorawebstudios.xyz/`.
It uses the `labsheild-online-test` Cloudflare Worker and a separate D1 database
with the same name. It has no R2 binding and only permits the authenticated
collector-provisioning test endpoint for labs enrolled in this test database;
it cannot receive real labs' reports or bookings.
The existing patient QR portal is not part of this deployment.

Four independently generated test accounts are listed in the local Windows
user's `AppData/Local/LabShieldPortalTest/credentials.txt`. The file is not in
this repository and its Windows permissions were restricted at deployment.
Do not publish these credentials or use them for a real lab.

The site serves the draft sign-in and workspace assets through
`test-portal.mjs`. `scripts/prepare-test-portal.cjs` generated the uploaded asset
module and the initial account hashes. It refuses to overwrite an existing
credential file; `--assets-only` prepares updated code without touching the
accounts or credentials. Updating the
Worker requires preserving the existing D1 binding, accounts, custom domain,
and the 15-minute cleanup schedule.

The test collector can create fictional online bills; they remain in the test
database and are not imported by an installed lab. Bills are subject to the
30-day cleanup. Report uploads, real-lab monitoring, associate linking and
commission tracking, and licence enforcement are not implemented for this
test deployment. Do not use real patient or payment information here.
