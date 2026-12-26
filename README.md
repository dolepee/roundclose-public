# RoundClose

**Grant rounds without a payout freeze.**

**[Open RoundClose on Stellar Testnet ↗](https://roundclose.dolepee.com/)** · No wallet or login required.

![RoundClose recorded Stellar Testnet lifecycle: 0.6 clear paid, 0.2 held paid, 0.1 returned, zero remaining](docs/roundclose-overview.svg)

[Judge walkthrough](#judge-walkthrough-about-90-seconds-no-wallet) · [Seven Testnet receipts](#genuine-testnet-proof) · [Local setup](#reproduce-without-a-wallet-or-funds) · [Contract](#contract-and-native-action-code) · [Limits](#what-is-not-claimed)

A sponsor locks a grant pool, its recipients and amounts, a per-recipient cap, three reviewers and decision/claim deadlines. One disputed award no longer blocks every uncontested award. Two distinct reviewers can approve or reject the held award; they cannot edit the other committed recipients or amounts.

RoundClose's Soroban contract separates payout eligibility, reviewer decisions and final accounting. Clear claims can be collected independently. Approval enables a separate held claim. Rejection makes only the predetermined capped bonus allocations claimable. An unanswered dispute times out to the sponsor without closing valid clear claims. After the claim cutoff, close returns only the unclaimed committed remainder to the immutable sponsor. This is a grant payment workflow, not an assessment of reviewer fairness or token issuer risk.

## Judge walkthrough (about 90 seconds, no wallet)

**Start with Evidence, then Practice, then Inspect.** The problem is simple: one disputed recipient should not freeze funds already committed to everyone else. RoundClose locks the rules in Soroban before payment, lets clear recipients claim independently, requires two distinct reviewer accounts to resolve the held award, and sends exactly unclaimed funds back to the immutable sponsor after cutoff.

1. Open **[Evidence](https://roundclose.dolepee.com/evidence/)** and follow the seven public Testnet receipt links for the same SBR7Q round. Confirm **0.9 funded, 0.8 paid, 0.1 refunded, 0 remaining**; clear payout happened before either approval, two separate zero-transfer votes unlocked the held award, and a reviewer relayed the final sponsor refund.
2. Open **[Practice workspace](https://roundclose.dolepee.com/workspace/)**. Validate or replace the 2–16-person fictional roster, choose one held award, lock the simulated policy, claim the clear award, approve twice, claim the held award, advance the fictional ledger and close. Reset to try rejection or timeout. Practice never writes the chain.
3. Open **[Inspect live round](https://roundclose.dolepee.com/inspect/)**, leave the public SBR7Q contract in the field and request one native-XLM state read. If the official providers are available and reconcile, observe the closed state and exact matching ledger header. If unavailable, no current result is claimed; recorded receipts remain available independently.

The public Cloudflare Pages product is generated from the same validated model and views, with browser-local practice and direct public read-only inspection; the full Node local product uses the default entry point below. An independent real browser verified the initial static release at five viewport widths (320–1440px), including custom 2/16-recipient rosters, manifest rejection/reopen, practice lifecycles and all receipt links. The refined branded presentation separately passed all six routes at 320, 390 and 1440px, with four compact navigation links, logo-only home navigation, keyboard focus, no clipping, and the same functional and proof checks. See [the presentation qualification](qa/branded-ux-local-browser-qualification.json). A single direct local-origin read reconciled the actual closed round at ledger 6451111. The final forest-and-ivory branded site and logo favicon were independently verified signed out at 10:49:29 UTC on 26 December 2026: all 12 public assets matched their exact bytes, security headers matched, six HTML routes and all 13 current and four historical receipt references were checked, and private paths returned 404. The favicon decoded on all seven product/error pages at 390 and 1440px in the separate browser review and again in an actual signed-out 390px production browser. The final production browser also passed the approval, rejection, timeout, custom two-recipient, manifest export/import and tamper-refusal flows, with no horizontal overflow, unexpected requests or browser errors. See [the final presentation qualification](qa/forest-ivory-favicon-qualification.json). A separate manual read from the deployed R2 branded release at **ledger 6451531** reconciled the same closed round: 0.9 committed, 0.8 paid, 0.1 refunded, zero remaining and zero native balance. This was observed at 10:35:15 UTC on 26 December 2026; future reads can differ or fail, and the page withholds a result unless the providers reconcile. Earlier RoundClose development, historical fixtures and the contract/harness remain separately identified below; December 25–26 proof and the editable planner/current-state inspection are the later product/evidence work. This is not a claim that every underlying dependency or historical implementation originated during the competition.

## What is different from a global approval gate?

A conventional *single pooled approval gate* would release zero of the 0.6 test XLM clear award before the second approval. On the same 0.9 test XLM committed pool, actual RoundClose clear payment occurred at ledger 6440013, **731 ledger closes before** the second approval at 6440744. That is two thirds of the committed pool already paid while the unrelated dispute remained unresolved. The subsequent 0.2 held claim and 0.1 sponsor refund reconcile to zero. The baseline is an explicit counterfactual rule, not a live measurement of another product. Separate recipient escrows can also avoid global blocking; the distinction is the single immutable pool, reviewer rules, capped deterministic rejection handling and end-of-round reconciliation.

## Reproduce without a wallet or funds

Use Node.js 24 (minimum 22.12), npm, and the pinned dependencies in this source tree.

    npm ci --ignore-scripts
    npm test
    npm start

The default start command opens the local no-wallet product, on loopback: editable practice planning, recorded evidence and a live native-XLM state inspector that performs read-only network requests only after a user clicks its form. For the optional generic role-bound native wallet **synthetic** QA desk, stop that process and run npm run preview:combined; use its new printed local URL. No API key, account, browser wallet, faucet or public chain write is involved in this practice workspace. The local checks use canonical Stellar SDK XDR and explicitly isolated test fixtures.

1. **Practice workspace:** validate 2–16 recipient rows, distinct public roles, cap and the held assignment; optionally save or reopen a validated practice plan; fund the fictional pool.
2. Claim a clear award while the held review is pending. Approve as Reviewer A, then Reviewer B: voting itself is not a payment. Claim the held award separately, then close after the practice cutoff.
3. Restart and test rejection or timeout. Notice that the other fixed allocations do not change and accounting reconciles.
4. **Testnet evidence:** three independent recorded rounds, exact public receipt references, and the reproduced native funding receipt verification. Practice activity never enters this page.
5. Optional: run npm run preview:combined to exercise the synthetic role-bound native-wallet QA desk. The mock extension and disposable *fixture* addresses are not actual Testnet wallets. Never fund or use these mock addresses on any network. Live signing and dispatch are excluded from this source export and remain held; this fixture cannot perform them.

## Genuine Testnet proof

25–26 December 2026, same approved and closed round SBR7Q. Seven actual transactions, one immutable policy: 0.9 test XLM funded, 0.6 paid while the held award was unresolved, two distinct reviewer accounts approved (zero XLM transfer), then 0.2 held award collected. After strict claim cutoff 6448351, Reviewer A relayed a 0.1 test XLM refund to the fixed sponsor at ledger 6450523 (application order 23; actual fee 0.0007994 test XLM). The independently verified recorded post-state at ledger 6450534 is closed, 0.8 paid, 0.1 returned, zero remaining and zero native balance. No sponsor signature was required after funding. This demonstrates distinct role accounts controlled by the project operator, not independent human reviewers.


| Lifecycle step | Testnet ledger | XLM transferred | Receipt |
|:---|---:|---:|:---|
| Deploy the rule | 6,439,087 | — | [Verify ↗](https://horizon-testnet.stellar.org/transactions/d56b8aa642e797609b3111bd0b23e9b02e8ba987b4018c1de60aad087948f718) |
| Commit pool | 6,439,344 | 0.9 | [Verify ↗](https://horizon-testnet.stellar.org/transactions/2271f73482b46039d6f1d48034704b9a035b10db8f9140b4f9133e1abd0427b9) |
| Clear recipient collects | 6,440,013 | 0.6 | [Verify ↗](https://horizon-testnet.stellar.org/transactions/2972d0e402d455013f9720fda4acb7bc8580d4dc344c8cdd7a6f7c48e8340008) |
| Reviewer A approves | 6,440,138 | 0 | [Verify ↗](https://horizon-testnet.stellar.org/transactions/8cef926cb7f8e7bda47c48d73eeba41d5e2e99455552df05cd5c047d1375a1fa) |
| Reviewer B approves | 6,440,744 | 0 | [Verify ↗](https://horizon-testnet.stellar.org/transactions/38f9e25db1572feae5aec7d1889208f3825b12b55cbb35c95f13ae41ecf373d2) |
| Held recipient collects | 6,440,858 | 0.2 | [Verify ↗](https://horizon-testnet.stellar.org/transactions/43cca7373f0bfe0462404910e23a7d02fae3c919e8098b16fb8c4e5d2ec1be64) |
| Close / immutable sponsor refund | 6,450,523 | 0.1 | [Verify ↗](https://horizon-testnet.stellar.org/transactions/0d04b2f870ac6d2491653b9217fb4f7e0e0daac74b1e9e9a627ea8c213839d60) |

**Contract:** `CC7HYETPFLOEH7ARD46Q2CVXA6YLFHSXM4UHED53ISKCAVFBV6QSBR7Q`

**Recorded final state:** ledger 6,450,534; 0.8 paid + 0.1 refunded = 0.9 committed; zero remaining.

The Evidence page presents these same seven official Horizon receipt links. The pinned public RPC receipt bytes and index are in evidence/sbr7q. The local verifier recomputes canonical transaction hashes, signatures, result commitments, native asset transfer events, immutable policy and committed state; the retained four-key state snapshot rechecks the final canonical header, closed state and native balance. No live network read is claimed by the recorded evidence. No private owner approvals or custody artifacts are included.


Earlier timeout round, 22 December 2026. Contract CBDZTTTNPIRMOZMV3SQ4YTCXMCPVC5QKBPMUYIM4LTQL3VAMBVCPITOT. Verified operator outcome: of 0.9 test XLM funded, a clear recipient collected 0.6 although the disputed award remained unresolved. After the cutoff, 0.3 returned to the sponsor and the committed balance was zero. That is an actual recorded payment and reconciliation, not merely a UI simulation. No reviewer approval, fair-review outcome, independent-human participation, adoption or held payout is claimed for this round.

- [Deploy](https://horizon-testnet.stellar.org/transactions/078ccfbedbaadb17ea4c3d6d660fb48d48d3deff8864901ae0625b67d752e19d)
- [Fund](https://horizon-testnet.stellar.org/transactions/ed84c74765ff0974d2f5321dc7a852473a17aefb57b9200dae096cd1d9a5743e)
- [Clear payment](https://horizon-testnet.stellar.org/transactions/39537c16a0bc2aeb56dccab89c52a18c186ea908ec3874440c36bd0b449ce430)
- [Close and refund](https://horizon-testnet.stellar.org/transactions/16ece8bf4d961510192db7cfeb51011afa536cde9eee48c66c461f82acf1e62e)

Separate ordinary long-window round, 23 December 2026. Contract CAHY6X2GIWMQW5MCMFLRZJWR2S2DOX4HNDTN5KWJ5CHSBHEBLPS46SHT. Verified deploy ledger 6404322, funding ledger 6404760, original recorded verification ledger 6404767. At funding: 0.9 test XLM committed, zero paid or refunded. The reproduced native receipt verifier validates both transaction hashes and public sponsor signatures, the exact constructor/pinned WASM, immutable policy, committed native transfer and historical state against captured official Stellar Lab storage. No held approval, payout or new complete settlement receipt is verified in this revision. The observations are historical, not current status.

- [Ordinary deploy](https://horizon-testnet.stellar.org/transactions/c355c3847e578257cd49ff8fbd3fcefce8014a1cd7af3264dc0cb84797b322ea)
- [Ordinary fund](https://horizon-testnet.stellar.org/transactions/e5a205970ac1a267419cf6f33a6df6bd706b75006f6a5d510c1d383a9e61be9e)

A separate 24 December supplemental observation records a successful official Lab simulation at ledger 6421129. The team independently reproduced the exact assembled unsigned body with the Stellar SDK offline: 0 signatures, estimated fee 0.3533193 test XLM, unsigned envelope hash fc83af36e74b9e17a651375411bf28f5fdca07c0ef45f2f25697c2b9c165b208. The fresh public-state check did not complete; the result expired and was retired. No fee paid, contract deployed, round funded or held award paid by that simulation. This is a team observation with retained private public-input bytes, not a transport or click-timing certificate, on-chain receipt, current-state check or sign authority. The public source note contains the public-safe digest summary only.

The Evidence page is read-only. Public transaction XDR and recorded state are pinned to exact SHA256 and never used as a fresh eligibility lease. All figures are test XLM, not redeemable funds. The earlier timeout, later funded-only record and completed approved round remain distinct.

## Contract and native action code

The original Rust contract, dependency locks, math tests and native Soroban harness are included under baseline. The contract supports 2–16 recipients, exactly one held award, a fixed 2-of-3 threshold, a recipient cap, and explicit ledger cutoffs. Rust 1.96+ is the documented minimum; Soroban SDK 25.1.0 and both lockfiles are pinned.

    npm run verify:contract-source

That checks the exact source and lockfile bytes and the previously observed Testnet code hash, not a new build. Follow [Contract reproduction and WASM checksum](CONTRACT-REPRODUCTION.md) to build with a normally available Rust toolchain, run the native harness and compare the resulting WASM SHA256. The expected Testnet code hash is 23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2. The machine-readable pins are in CONTRACT-BUILD-PINS.json. The exact historical compiler patch was not independently recorded. Current cloud reproduction did not rebuild WASM because Cargo and rustc were unavailable. A source hash check or successful native harness alone is not a byte-identical deployment attestation; the built WASM must also match.

### Historical developer baseline

baseline/README.md documents the earlier 15-clear-recipient example and RCUSD test-issued asset. RCUSD is not Circle USDC, native XLM or a redeemable asset. That original Testnet runner includes explicit live-writing modes for the historical development workflow; it is **not** part of the judge quickstart, is not a supported live route in this export, and should not be invoked automatically. The genuine native-XLM receipts above are separate from the historical RCUSD example.

## Local native-XLM current-state inspector

The separate native-XLM-only state inspector accepts a canonical RoundClose contract address and uses exactly four public ledger keys in one documented Gateway Testnet RPC response; an exact independently fetched Horizon ledger header and RPC checkpoint must match, and freshness, exact deployed WASM bytes, native SAC, policy/state schema, deterministic capped rejection bonus vector, accounting, and native balance must reconcile. It has no wallet, credentials, transaction assembly, sign or Send function. An independent actual Mac qualification read closed SBR7Q, reconciled 0.8 paid, 0.1 refunded, native balance zero, and rejected an unknown canonical address; wrong code, invalid address and native SAC fail closed. The integrated local product exposes this no-wallet reader at /inspect only after a manual form request, with same-origin CSRF, one request at a time, 30-second manual rate limit and no write route. The public Pages site uses the same core browser reader on demand; its production-origin read was independently verified at ledger 6451531 on 26 December 2026. Generic wallet actions remain held. Retained historical fixtures at ledgers 6440875 and 6450534 demonstrate the parser; the actual captured Mac qualification at ledger 6450653 is independently replayed in tests, including unknown canonical input and tampered deterministic bonus vector. None of the retained fixtures represents present eligibility. State-only identity is not receipt provenance. Use npm start for the local product with the manually triggered live inspector; npm run preview:product is the offline practice/evidence fixture with no live egress. If the provider is unavailable, the inspector reports no current result.

## What is not claimed

The legacy paired official reader and generic live action adapter/public wallet mount remain disabled. The integrated native-XLM read-only inspector is available locally and on the public Pages site, subject to official provider availability; a current state is asserted only if the requested official read reconciles, and is never individual receipt provenance. No private live transaction operator, custody or authorization process is included. The practice workspace and optional native wallet QA are synthetic. Seven verified actual receipts establish the closed approved round. A generic self-service live wallet lifecycle, production security audit, independent-human reviewer control and real-world adoption are not asserted. Historical timeout and funded-only proof remain separately inspectable. Testnet history can expire or reset. No personal, old-wallet or private signer credentials belong in this source.

## Cloudflare Pages public product

Use the exact pinned npm dependencies, then run:

    npm run build:pages
    npm run test:pages

This builds the allowlisted static assets in `cloudflare-dist` from the same model, view, and independently verified evidence. Deploy only that generated directory as static Pages assets. The official project uses an existing branded Pages domain; no Functions or server processes are needed. No Functions, Workers, KV, payment, account secret, wallet route or DNS change is needed. The generated `LICENSES.txt` preserves dependency licenses. The default browser SDK bundle uses the SDK's fetch variant, not the separate Axios bundle.

Practice inputs stay in the tab's memory; refreshing starts a fresh fictional round. Save a validated manifest if desired. There is no server session, no server action, and Content Security Policy forbids HTML form network submissions. The inspector contacts only fixed official Testnet Gateway/Horizon endpoints on a manual click, with a 30-second per-tab cooldown and bounded responses. Direct browser access depends on the providers' CORS and network availability; no current result is shown if either fails. The exact local Node inspector remains available through `npm start`. The read-only inspector passed independent local-origin and branded-origin browser reads on the preceding presentation release on 26 December 2026; see [the original public-only qualification summary](qa/cloudflare-local-browser-qualification.json). The R2 release passed the independent six-route browser review and real branded-origin inspector read: [R2 qualification](qa/branded-ux-local-browser-qualification.json). The final forest-and-ivory presentation and logo favicon passed the separate exact static browser review and signed-out asset/header readback: [final qualification](qa/forest-ivory-favicon-qualification.json). No additional chain query was made for this presentation-only release. The canonical production site is [roundclose.dolepee.com](https://roundclose.dolepee.com/).

## Hosted no-wallet boundary (alternative Node adapter)

The opt-in hosted build accepts only the exact provider-generated HTTPS origin, never arbitrary Host/forwarded-origin values. Sessions are short-lived and memory-only, with secure HttpOnly SameSite cookies and exact same-origin CSRF. Use fictional names and public labels only; avoid personal or sensitive details. No credentials, wallet or transaction route is exposed. A single process permits one official read at a time, a 30-second cooldown and at most 120 manual reads per 24-hour process window. Process restarts reset the memory-only budget; these are bounded load guards, not a durable service quota or production security certification. Recorded Evidence and Practice do not require any chain read.

Run tests with the exact lockfile. The clean verification passed **61 Node tests and seven static/browser-runtime and presentation tests**, plus a 19-check default HTTP judge walkthrough. The top-level npm test suite includes the historical raw evidence and mutation-refusal checks as well as the product and native fixture tests. A five-screen local browser check is provided at qa/actual-history-browser.py; it requires a normally available Chromium executable.

For the complete loopback-only judge walkthrough (approval, rejection, timeout, accounting and historical evidence navigation), run python3 qa/judge-http-walkthrough.py. The original timeout proof remains byte-pinned; the product presentation changes only its navigation, styling and favicon, adding a return link without altering the recorded proof body.
