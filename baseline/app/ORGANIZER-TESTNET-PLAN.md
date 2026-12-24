# Custom organizer handoff on Stellar Testnet

## Use the worksheet without a wallet

Start with **Organizer worksheet** and **Preview draft**. This checks the
text you entered, not wallet ownership, token balances or a live round. Save
the draft JSON privately if you want to reopen it. The fictional example
cannot become a real Testnet plan. No wallet or Testnet request is needed.

The optional handoff is off by default and is loopback only. To enable it
for a prepared Testnet fixture, run the integrated server with
ROUND_ENABLE_TESTNET_READS=1 ROUND_ENABLE_ORGANIZER_HANDOFF=1 node app/server.cjs.
Open the local Organizer worksheet. You can skip the handoff and use the
draft-only controls at any time. To turn it off, stop the server and restart
it without both flags. Reopening a handoff only restores local form fields.

## RCUSD: get the Testnet prerequisites first

- Arrange a **preissued, test-only RCUSD** from an approved disposable issuer
  and bring both its public G issuer address and its canonical Stellar Asset
  Contract C address on Testnet. This app does not issue the token or set up
  its asset contract. A Stellar Testnet faucet provides only test XLM, not
  this issuer's RCUSD. RCUSD is not USDC and has no real value.
- Use a dedicated Testnet organizer account. It needs an authorized RCUSD
  trustline holding at least the full planned total, and enough spendable test
  XLM for reserves and fees. Each recipient needs an authorized trustline for
  this exact issuer with room for its largest possible award. The organizer,
  recipients and reviewers must be distinct, with active Testnet accounts.
  Reviewers need spendable test XLM. Ask the fixture/operator who set up the
  asset if you do not already have these prerequisites. Do not switch
  assets, use a personal or Mainnet wallet, or paste secret keys into this app.
- Generate one public 32-byte deployment salt for a new draft, for example
  with node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))".
  Keep that same salt with the draft. Do not replace it if the network is
  slow or an earlier transaction's ledger status is unclear.

## Optional native Testnet XLM preparation

Use the canonical native Stellar Testnet Asset Contract

`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

as the draft token contract. No issuer or trustlines are needed. Every
participant still needs an active Testnet account. The organizer must cover
the entire pool and fees in spendable test XLM after reserves and liabilities.
1. **Check unsigned deployment.** Enter and keep one 32-byte deploy salt.
   Deployment itself does not transfer pool funds or pay grants, but a
   submitted transaction can incur a network fee. The preview charges nothing.
   If a ledger closes mid-check, RoundClose retries a complete, valid forward
   Testnet observation up to twice with the same draft and salt. It does not
   retry missing or invalid records, an occupied slot, or a fee-cap refusal.
2. **Verify deployment and check unsigned funding.** This requires a separate,
   already confirmed deployment receipt for the exact draft and salt. The
   funding check only simulates the exact account, round and amount.

For either native preview, check the action, source, asset, fee and bounds in
a trusted Testnet wallet, then choose **Reject or Cancel. Do not sign or
submit.** There is no native step 3: funded-board attachment, payout and
close are not supported for native XLM in this preview.

## Read-only native Testnet settlement check

For a round that already exists, start the normal local app on 127.0.0.1 with
`ROUND_ENABLE_TESTNET_READS=1 ROUND_ENABLE_NATIVE_SETTLEMENT_READS=1 node --use-env-proxy app/server.cjs`.
From **Organizer worksheet**, choose **Check live Testnet settlement receipts**.
This separate opt-in does not enable the organizer signing or handoff workflow.

Paste the saved native settlement references JSON: the original native
receipt packet (the exact saved draft, native asset contract, salt, verified
deployment and funding hash/ledger) plus the recorded payout and refund
hash/ledger references. Use the existing `saveNativeReceiptPacket` and
`saveNativeSettlementReferences` helpers in `app/native-round-read.cjs`
when preparing the packet from a receipt journal. Do not add vote hashes as
settlement transfers, or include wallet XDR, secrets, or signatures.

The screen matches exact public Testnet receipts against a fresh, pinned
round state before it shows amounts. It shows the recorded decision, not
independently verified vote receipts or vote order. Missing, expired, pruned,
mismatched or unavailable evidence shows no partial amounts. It does not save
the packet, read wallet balances, prepare claims, issue refunds, or close a
round. The separate offline fixture desk remains fixture-only.

## RCUSD: work through the three phases

1. **Check unsigned deploy.** Enter the issuer and salt. The app checks
   pinned code, token, account and fee conditions and simulates the exact
   constructor. Nothing is signed or sent. Copy the organizer handoff before
   leaving. When the exact same-ledger simulation passes, copy the **full
   unsigned Testnet envelope** for independent wallet review. Only a separately
   confirmed deployment provides the receipt hash for step 2.
2. **Verify deploy and check unsigned fund.** Keep the same draft, issuer and
   salt, add the confirmed original deployment transaction hash, and choose
   step 2. The receipt must match the exact single-operation deployment; the
   instance must still be unfunded and untouched. The app displays the
   checked deployment receipt and simulates the separate fund operation.
   No credits move here.
3. **RCUSD only: check both receipts and attach.** Only if a separate funding transaction
   has been confirmed, add that transaction hash and choose step 3. The board
   opens only after both receipts, code, token, original policy and current
   funded state agree. It shows the checked deployment and funding receipts.
   They do not prove any payout to recipients.

The checks return the selected phase and valid public fields. Copy the
organizer handoff JSON if you may leave. It includes the draft, issuer, salt
and entered receipt references, not verification or signing material; keep
it private because it includes draft labels. Pasting it under **Reopen saved
draft or organizer handoff** does not call Stellar. Run the selected phase
again to recheck. For RCUSD only, the custom board is a one-time checked view, not a stored
round. **Default payout board** goes elsewhere. **Review this exact round**
uses a temporary link in this running local preview, kept in memory for up to
one hour. Every review request rechecks both receipts and the current funded
state. It never falls back to the default round. Recheck step 3 to renew a link
if it expires or the server restarts. Use **Return to this
organizer handoff** while you are on the checked custom board, or paste its
saved JSON in the worksheet and reverify both receipts later.

## What your external wallet tool needs

RoundClose's official, opt-in Testnet workflow assembles a full unsigned
transaction for the exact checked deployment or funding action. It uses the
same verified ledger's public organizer sequence, simulation and cap, with
time and ledger bounds. Check the displayed source, action, round, test asset,
fee and expiry before any separate wallet action. Funding also verifies the
exact transfer from the organizer to that round. The deployment checks the
pinned constructor policy without transferring pool funds or paying grants.
An unsigned preview never incurs fees.

Copy **the full unsigned envelope** only into a trusted Stellar Testnet tool
that supports inspecting Soroban transaction XDR. An operation-only test
fixture or a draft cannot authorize anything; do not put operation XDR or an
envelope in a wallet transfer field. Keep keys in your wallet.
RoundClose does not integrate or certify an organizer wallet. If its review view
cannot show the exact action and fee, stop. For native XLM, choose **Reject
or Cancel**; never sign or submit these inspection previews. For RCUSD,
signing and submission are separate and must be separately authorized. Match
the original prepared hash before assuming an ambiguous or missing RCUSD
receipt allows preparing another action.

The worksheet never authorizes actual fees. A phase only
estimates the base and resource fee. The organizer needs that fee plus at
least 0.1 spendable test XLM after reserves and liabilities. Participants
also need at least 0.1 spendable test XLM. Deployment and funding each default
to a 0.1 test XLM fee cap; a local operator can raise only the deployment
simulation cap through ROUND_TESTNET_DEPLOY_MAX_FEE_XLM (maximum 5 test XLM)
for explicitly approved dry runs. Funding remains capped at 0.1 test XLM.

Only official Testnet reads and unsigned simulations are used. Funding checks
one fresh combined ledger snapshot with both simulations and retries only
verified forward drift. Restoration, mismatched evidence, denied simulation
and over-budget fees fail closed. Do not infer that an unseen transaction
failed or repeat it automatically. The app never connects to a wallet,
stores a signing key or broadcasts. A live custom funded workflow remains a
separate acceptance gate.


### Pay and verify an award in a verified custom round

After step 3, open **Open payouts for this exact round**. The local link has the
same expiration and independent funding checks as the exact reviewer link.
The desk shows the recorded funded, paid, refunded and remaining amounts.
A cleared recipient or an independent relay can preview the corresponding
unsigned Testnet payout while the dispute stays held. After two matching votes,
use the exact original award or fixed bonus offered by the desk. If no decision
is reached at the cutoff, the desk can prepare the fixed refund of just the
disputed award before the claim cutoff. Once all recipients' claim window is
over, use **Final close** instead. It returns only the remaining committed units
to the locked sponsor and records the round as closed even if no transfer was
needed. If the sponsor cannot receive the exact asset, a positive refund cannot
complete. Verify the final close and, if one was recorded separately, the
earlier dispute refund with their own exact hashes. An earlier refund included
in contract totals is not a second payment from the close transaction.

Each unsigned preview uses the public, non-sponsor source account and simulates
the exact action on the same checked ledger. Inspect the amount, recipient,
source and fee before any separate wallet action. The desk never signs, connects
to a wallet or submits. A preview is not a recorded payment. Check an existing
receipt by exact transaction hash; a missing or mismatched receipt is not
confirmation. Keep the same hash when a receipt is still pending.
