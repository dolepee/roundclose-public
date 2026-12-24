# Reviewer desk

On the default payout board, **Reviewer desk** opens the configured default
round. On a newly verified custom board, use **Review this exact round** for
the organizer's round. Its local link expires after at most one hour and
requires rechecking both receipts and the live funded state on every request.
If it expires, reopen the saved organizer handoff and recheck step 3. A custom
link cannot open the default round or the fictional practice round instead.

Use an assigned **public** Stellar Testnet reviewer address. Opening the dispute is not authorization. The round’s immutable reviewer set, live ledger and vote masks determine whether a decision can be prepared.

1. Select **Approve this award** or **Reject this award**, then **Review exact vote**. The reviewed action has one named method, one matching reviewer argument, an exact round, a Testnet fingerprint, a fee cap and a short time bound. Only a fresh Testnet simulation can produce the unsigned request.
2. The preview does not take secrets, use a wallet automatically, sign or broadcast. The reviewer can take the unsigned request to an ordinary Stellar Testnet wallet, verify every displayed field and leave automatic submission off. An authorized Testnet submitter must independently verify the signed contents before submitting it. The standalone desk itself does not ingest signed envelopes.
3. Check the exact prepared hash after submission. The receipt must match this round and reviewer and carry the expected Testnet signature. A successful vote, the threshold decision, and later token movement are separate displayed facts. Missing or inconsistent evidence does not count as approval, rejection or payment, and never triggers an automatic retry.

Start the loopback preview with `node app/server.cjs`. Reviewer desk opens practice by default. Turn on explicit private Testnet read access only with `ROUND_ENABLE_TESTNET_READS=1 node --use-env-proxy app/server.cjs` and the proof settings described in the root README. To try the experience without a proof, account, RPC request or transaction, open `/review/practice` and choose **Open the sample dispute**. Every practice state is explicitly labeled. The sample never generates a wallet request.

Run the local tests with `node --test app/view.test.cjs app/reviewer.test.cjs app/reviewer-handoff.test.cjs`. The handoff tests use synthetic keys and transactions expired in 1970, never a real wallet. For browser QA, put `playwright-core@1.56.1` and `@sparticuz/chromium@141.0.0` in an isolated tools directory *outside* this source tree, then point `ROUND_UI_TOOLS` at that directory and run `node app/reviewer-browser.cjs`. The browser test uses a local mock with outbound browser requests blocked. Browser tools are not application dependencies.

Not proven by browser-mock checks: end-to-end wallet-native signing through this new desk, product-integrated submission, Mainnet, or third-party users. The separate existing two-reviewer Testnet proof remains the evidence for ordinary wallet signatures and full settlement.

### Check a wallet handoff before a separate submission

The organizer's authorized Testnet submitter can verify a returned vote locally,
without connecting a wallet or contacting Stellar. In a trusted conversation,
get the **Round contract**, **Reviewer wallet**, named decision and **Vote
fingerprint** from the original review page, separately from the signed bytes.
Do not calculate the expected fingerprint from the bytes you are asked to send.

The verifier accepts one signed envelope through private local input. Keep the
envelope, recovery phrase and signing keys out of shell arguments and logs.
If using a temporary file approved for the rehearsal, limit it to the submitter
and remove it promptly. The web app does not accept signed envelopes.

```sh
node app/reviewer-handoff.cjs ROUND REVIEWER reject FINGERPRINT < PRIVATE_LOCAL_INPUT
```

Use lowercase `approve` or `reject` to match the reviewed decision. The
offline check verifies the exact Testnet fingerprint, reviewer and signature,
named call, one matching source-account authorization, capped fee and expiry.
It prints only public facts. A match does **not** authorize submission, prove
the round is still open, or confirm that the vote settled. Before a separately
authorized test submit, recheck the official Testnet account sequence, the
live round and this exact hash, and do not resend after an ambiguous response.
If a wallet warning is unclear or the named decision cannot be checked in its
confirmation, stop. This addition does not connect or submit from the wallet.
