# LabShield cloud connectivity demo

This Worker displays fictitious sample data and tests read-only D1 and private R2 bindings. It does not implement the real cloud portal, authentication, QR tokens, payments, synchronization, or uploading. Never use it for patient data.

In Cloudflare Workers & Pages, create a separate test Worker. Paste the contents of `worker.mjs` into its editor. Add D1 binding `DB` pointing to `labshield-portal`, and R2 binding `REPORTS` pointing to `labshield-patient-reports`. Deploy the test Worker to its workers.dev address. Open `/demo` and then `/demo/check`. Do not change existing DNS or We Care's tunnel.

The R2 connectivity check only sends a HEAD request; it does not write or change any objects. The D1 check only runs `SELECT 1`. Normal Cloudflare request and R2 operation quotas apply.
