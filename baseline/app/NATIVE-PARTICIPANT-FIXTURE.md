# RoundClose participant check (offline fixture)

This standalone loopback desk exercises a first-time reviewer or recipient opening a round without the organizer's private worksheet. It is not mounted by the normal RoundClose app. It is not a live Testnet result or a signing path.

1. From the repo with dependencies installed, run `node app/native-participant-flow-fixture.cjs`. It prints a loopback URL and one synthetic locator, reviewer address and recipient address. Stop it with Ctrl+C when done.
2. Open that URL in a fresh browser. Paste the synthetic locator and one of the public fixture addresses. Select **Check fixture round and address**.
3. The result labels any match as a simulated assignment, not ownership. Funding and remaining funds are whole-round fixture amounts, not individual awards, wallet balances or payout receipts. Use another valid fixture-format public address to see no assignment. Never enter wallet credentials, transaction data or the private organizer draft.

Opening the page does not fetch evidence. The explicit form submission rereads the exact two distinct receipts, verifies the Testnet-format native XLM constructor and funding event using the checked SDK, and confirms current accounting against a pinned fixture ledger before showing a result. The locator holds only the network, explicit synthetic provenance, native asset, round and paired public identifiers. The verifier derives the technical terms from the signed fixture deployment receipt, not from private organizer names or titles. The result shows only the public address entered, even when the constructor identifies other people by address. A role value in the URL or locator cannot preselect a role.

The fixture guard accepts only explicitly configured local doubles for the three Stellar reads. No chain requests, wallet connections, vote, claim, deployment or submission are available. Missing or expired receipt history, incomplete/stale state, or policy/accounting mismatches produce no amounts or assignment. A separate live implementation and real role authorization would still be required.

Run focused checks with `node --test app/native-participant-{locator,fixture-desk}.test.cjs`. The optional Chromium acceptance runner is `app/native-participant-fixture-browser.cjs` and uses the existing `ROUND_UI_TOOLS` and `ROUND_UI_CHROME` environment variables.
