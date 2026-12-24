# RoundClose | Grant rounds without a payout freeze

A sponsor locks a grant pool, its recipients and amounts, a per-recipient cap, three reviewers and decision/claim deadlines. One disputed award no longer blocks every uncontested award. Two distinct reviewers can approve or reject the held award; they cannot edit the other committed recipients or amounts.

RoundClose's Soroban contract separates payout eligibility, reviewer decisions and final accounting. Clear claims can be collected independently. Approval enables a separate held claim. Rejection makes only the predetermined capped bonus allocations claimable. An unanswered dispute times out to the sponsor without closing valid clear claims. After the claim cutoff, close returns only the unclaimed committed remainder to the immutable sponsor. This is a grant payment workflow, not an assessment of reviewer fairness or token issuer risk.

## Reproduce without a wallet or funds

Use Node.js 24 (minimum 22.12), npm, and the pinned dependencies in this source tree.

    npm ci --ignore-scripts
    npm test
    npm run preview:product

Open the printed loopback URL. No API key, account, browser wallet, faucet or public chain write is involved in this practice workspace. The local checks use canonical Stellar SDK XDR and explicitly isolated test fixtures.

1. **Practice workspace:** validate editable recipient amounts, cap and the held assignment; fund the fictional pool.
2. Claim a clear award while the held review is pending. Approve as Reviewer A, then Reviewer B: voting itself is not a payment. Claim the held award separately, then close after the practice cutoff.
3. Restart and test rejection or timeout. Notice that the other fixed allocations do not change and accounting reconciles.
4. **Testnet evidence:** two independent recorded rounds, exact public receipt references, and the reproduced native funding receipt verification. Practice activity never enters this page.
5. Optional: run npm run preview:combined to exercise the synthetic role-bound native-wallet QA desk. The mock extension and disposable *fixture* addresses are not actual Testnet wallets. Never fund or use these mock addresses on any network. Live signing and dispatch are excluded from this source export and remain held; this fixture cannot perform them.

## Genuine Testnet proof

Earlier timeout round, 22 December 2026. Contract CBDZTTTNPIRMOZMV3SQ4YTCXMCPVC5QKBPMUYIM4LTQL3VAMBVCPITOT. Verified operator outcome: of 0.9 test XLM funded, a clear recipient collected 0.6 although the disputed award remained unresolved. After the cutoff, 0.3 returned to the sponsor and the committed balance was zero. That is an actual recorded payment and reconciliation, not merely a UI simulation. No reviewer approval, fair-review outcome, independent-human participation, adoption or held payout is claimed for this round.

- [Deploy](https://horizon-testnet.stellar.org/transactions/078ccfbedbaadb17ea4c3d6d660fb48d48d3deff8864901ae0625b67d752e19d)
- [Fund](https://horizon-testnet.stellar.org/transactions/ed84c74765ff0974d2f5321dc7a852473a17aefb57b9200dae096cd1d9a5743e)
- [Clear payment](https://horizon-testnet.stellar.org/transactions/39537c16a0bc2aeb56dccab89c52a18c186ea908ec3874440c36bd0b449ce430)
- [Close and refund](https://horizon-testnet.stellar.org/transactions/16ece8bf4d961510192db7cfeb51011afa536cde9eee48c66c461f82acf1e62e)

Separate ordinary long-window round, 23 December 2026. Contract CAHY6X2GIWMQW5MCMFLRZJWR2S2DOX4HNDTN5KWJ5CHSBHEBLPS46SHT. Verified deploy ledger 6404322, funding ledger 6404760, original recorded verification ledger 6404767. At funding: 0.9 test XLM committed, zero paid or refunded. The reproduced native receipt verifier validates both transaction hashes and public sponsor signatures, the exact constructor/pinned WASM, immutable policy, committed native transfer and historical state against captured official Stellar Lab storage. No held approval, payout or new complete settlement receipt is verified in this revision. The observations are historical, not current status.

- [Ordinary deploy](https://horizon-testnet.stellar.org/transactions/c355c3847e578257cd49ff8fbd3fcefce8014a1cd7af3264dc0cb84797b322ea)
- [Ordinary fund](https://horizon-testnet.stellar.org/transactions/e5a205970ac1a267419cf6f33a6df6bd706b75006f6a5d510c1d383a9e61be9e)

A separate 24 December supplemental observation records a successful official Lab simulation at ledger 6421129. The team independently reproduced the exact assembled unsigned body with the Stellar SDK offline: 0 signatures, estimated fee 0.3533193 test XLM, unsigned envelope hash fc83af36e74b9e17a651375411bf28f5fdca07c0ef45f2f25697c2b9c165b208. The fresh public-state check did not complete; the result expired and was retired. No fee paid, contract deployed, round funded or held award paid by that simulation. This is a team observation with retained private public-input bytes, not a transport or click-timing certificate, on-chain receipt, current-state check or sign authority. The public source note contains the public-safe digest summary only.

The Evidence page is read-only. Public transaction XDR and recorded state are pinned to exact SHA256 and never used as a fresh eligibility lease. All figures are test XLM, not redeemable funds. The earlier timeout demonstration and later funded-but-pending round remain distinct.

## Contract and native action code

The original Rust contract, dependency locks, math tests and native Soroban harness are included under baseline. The contract supports 2–16 recipients, exactly one held award, a fixed 2-of-3 threshold, a recipient cap, and explicit ledger cutoffs. Rust 1.96+ is the documented minimum; Soroban SDK 25.1.0 and both lockfiles are pinned.

    npm run verify:contract-source

That checks the exact source and lockfile bytes and the previously observed Testnet code hash, not a new build. Follow [Contract reproduction and WASM checksum](CONTRACT-REPRODUCTION.md) to build with a normally available Rust toolchain, run the native harness and compare the resulting WASM SHA256. The expected Testnet code hash is 23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2. The machine-readable pins are in CONTRACT-BUILD-PINS.json. The exact historical compiler patch was not independently recorded. Current cloud reproduction did not rebuild WASM because Cargo and rustc were unavailable. A source hash check or successful native harness alone is not a byte-identical deployment attestation; the built WASM must also match.

### Historical developer baseline

baseline/README.md documents the earlier 15-clear-recipient example and RCUSD test-issued asset. RCUSD is not Circle USDC, native XLM or a redeemable asset. That original Testnet runner includes explicit live-writing modes for the historical development workflow; it is **not** part of the judge quickstart, is not a supported live route in this export, and should not be invoked automatically. The genuine native-XLM receipts above are separate from the historical RCUSD example.

## What is not claimed

The public/native official reader, action adapter and public wallet mount stay disabled in this source candidate. No private live transaction operator, custody or authorization process is included. The shipped practice display and generic native action desk are synthetic. A complete new live no-wallet-controlled Testnet lifecycle, genuine normal external wallet interaction, current chain state, production security audit, independent-human reviewer control and real-world adoption are not asserted. The earlier genuine payout/refund and later genuine funding are separately inspectable. Testnet history can expire or reset. No personal, old-wallet or private signer credentials belong in this source.

Run tests with the exact lockfile. The top-level npm test suite includes the historical raw evidence and mutation-refusal checks as well as the product and native fixture tests. A five-screen local browser check is provided at qa/actual-history-browser.py; it requires a normally available Chromium executable.

For the complete loopback-only judge walkthrough (approval, rejection, timeout, accounting and historical evidence navigation), run python3 qa/judge-http-walkthrough.py. The original timeout proof excerpt remains byte-pinned, and the integrated presentation adds only Home and Back to evidence return links.
