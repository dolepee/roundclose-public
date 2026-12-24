# RoundClose: first organizer and reviewer run

RoundClose keeps cleared grants payable while one award is under review. This guide uses **Stellar Testnet and disposable accounts only**. The app never signs or sends a transaction. An optional native XLM worksheet helper can read the selected Varial public address.

## Start in the right mode

1. **Practice:** Start the app with `node app/server.cjs`. In the [Organizer worksheet](http://127.0.0.1:8721/organizer), choose **Load fictional round**, then **Preview draft**. In [Reviewer practice](http://127.0.0.1:8721/review/practice), choose **Open the sample dispute**. Neither can make a wallet request or write to Stellar.
2. **Inspect a Testnet action:** With an approved fixture, start the private local app with `ROUND_ENABLE_TESTNET_READS=1 ROUND_ENABLE_ORGANIZER_HANDOFF=1 node app/server.cjs`. The Testnet worksheet can export a full unsigned transaction after its checks pass. That output is not a completed transaction, and opening it in a preview does not fund a round.
3. **Work with a funded round:** Use **Verify both receipts and open funded board** only after separate deployment and funding receipts are confirmed. An attached board confirms the exact funding, not any payout or vote.

## Native XLM organizer account setup

For the local opt-in account helper, start `ROUND_ENABLE_TESTNET_READS=1 ROUND_ENABLE_ORGANIZER_HANDOFF=1 ROUND_ENABLE_NATIVE_WALLET_SETUP=1 node app/server.cjs`. Open the Organizer worksheet in a browser with Varial already installed and choose a disposable Stellar Testnet account in the wallet. Select **Use my Varial Testnet account** and approve sharing the public address only; the worksheet will fill the organizer and native XLM contract. It won't replace a different saved organizer or another asset. You can enter both fields manually instead.

An optional read-only **Organizer sequence checked** card is available with `ROUND_ENABLE_NATIVE_APPROVAL_READ=1` added to those local settings. It gives a current Testnet ledger and sequence for the exact prepared request, not wallet ownership or approval. If the sequence changed, or the account and ledger could not be verified together, the preview is withheld. Check the same phase again.

This step does not prove account ownership or activation, request faucet credit, prepare a transaction, or save a wallet session. The existing native deployment and funding requests are still for inspection and cancellation only. Review, claims and final close in the steps below are the issued RCUSD path, not native self-serve.

## Organizer: draft, inspect, attach (issued RCUSD)

Get an approved fixture from the test operator: the organizer's public address, 2 to 16 recipients, three distinct reviewers, the RCUSD issuer's public G address and matching token contract (C address), and the planning, decision and claim ledger numbers. These numbers are network checkpoints. The decision cutoff comes before the claim cutoff. Use one 32-byte deployment salt (64 lowercase hex characters) and keep it with the draft.

Friendbot gives test XLM, **not RCUSD**. The organizer needs the full pool on an authorized trustline for the exact issuer. Recipients need authorized trustlines with room for their largest awards, including bonuses. Accounts must be active and have spendable test XLM for fees. RCUSD is not USDC and has no real value.

1. In **Organizer worksheet**, enter the fixture, hold one award and choose **Preview draft**. Check the allocations and save the draft privately.
2. In **Testnet organizer handoff**, enter the issuer and salt. Select **Check unsigned deployment**, then **Check selected phase**. A passing result shows **Full unsigned Stellar Testnet transaction**. Deployment creates the round, not a transfer. Stop if the fee check fails.
3. After a separate, authorized deployment is confirmed, keep the original draft, issuer and salt, enter its hash and choose **Verify deployment and check unsigned funding**. A passing result shows the exact funding transfer. Simulation does not move RCUSD.
4. After separate, authorized funding is confirmed, add its hash and choose **Verify both receipts and open funded board**. Check the round contract and both confirmed receipts. Do not attach using a pending hash, an estimate or a wallet screen.

### Inspect and cancel without signing

Copy **only the full unsigned envelope (XDR)** into the inspection view of a trusted Soroban-capable tool set to **Stellar Testnet**. Do not use a transfer form or enable automatic submission. Compare the public source, exact action and round, fee and expiry against RoundClose. For funding also match the RCUSD issuer or token contract, recipient round and amount. Compare the prepared hash if the tool shows it. If a field cannot be verified or a warning is unclear, stop. **For a compatibility check, cancel without signing or sending, even when everything matches.** If the preview expires, recheck the same draft. If something may already have been sent, check the original hash before preparing another action. Never paste a recovery phrase, secret key or signed envelope into RoundClose.

## Reviewer: open the same dispute and verify the exact vote

1. From the attached board use **Review this exact round**, not default navigation. Enter your assigned public wallet address and choose **Open assigned dispute**. Check the round and held amount.
2. Choose **Approve this award** or **Reject this award**, then **Review exact vote**. Under **Get the unsigned wallet request**, inspect and cancel as above. Compare the named vote, reviewer address, round, fee, expiry and vote fingerprint. An unsigned preview records no vote.
3. After an authorized test submitter independently verifies and sends the vote, use **Check receipt** on its exact hash. Two different assigned reviewers must have matching votes by the inclusive decision cutoff. A vote receipt is not a payout receipt. See the [Reviewer desk guide](REVIEWER.md) for the separate verifier handoff.

## Finish or resume

Use **Open payouts for this exact round**. Verify a cleared recipient's successful receipt while the dispute remains held. After the decision, verify the applicable payment or any separately recorded dispute refund. **Final close** opens only after the inclusive claim cutoff and uses a non-sponsor relay for its unsigned preview. Verify the exact close hash, separately from any earlier dispute refund. Check **paid + refunded = funded** with zero remaining. A close returning zero RCUSD still has its own receipt.

If a link expires (up to one hour) or the local server restarts, choose **Reopen saved draft or organizer handoff** and recheck both original receipts in the worksheet. Reopening restores the fields, not previous verification or an unsigned envelope. Custom links work only on the organizer's local server. A reviewer on a different computer needs a separately authorized local checkout and must reattach the approved fixture there. Keep saved handoff labels private.

**What is verified:** local tests exercised the latest organizer, payouts and close screens with synthetic evidence. A fresh official simulation and wallet inspection of the exported organizer envelopes are still separate Testnet checks. Issuance, trustline changes, all signatures and any submissions require separate authorization and are not part of this walkthrough. For setup details, see the [Testnet handoff guide](ORGANIZER-TESTNET-PLAN.md).
