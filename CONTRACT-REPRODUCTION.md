# Contract reproduction and WASM checksum

The native Soroban contract and harness are preserved under baseline. Soroban SDK is exactly 25.1.0; Cargo.lock and native-harness/Cargo.lock, Rust sources and test inputs are pinned in CONTRACT-BUILD-PINS.json.

The previously observed deployed WASM code hash for the native-XLM ordinary round is:

    23d4792c37fa1acb724dade5abbd3bee5fb87073565ab94a69d80144fe9f6dd2

It is the SHA256 of the deployed WASM byte sequence, independently checked against the recorded constructor and contract storage in the historical Testnet funding evidence. Contract CAHY6X2GIWMQW5MCMFLRZJWR2S2DOX4HNDTN5KWJ5CHSBHEBLPS46SHT. This file is not proof that the current source has freshly rebuilt into that precise byte sequence. The exact historical compiler patch version was not independently recorded.

## 1. Verify source and lockfile integrity

From the root of the extracted source archive, verify the source manifest (GNU sha256sum):

    sha256sum -c SOURCE-SHA256SUMS.txt

Or on macOS using its normal shasum:

    shasum -a 256 -c SOURCE-SHA256SUMS.txt

Then run the Node-only check (already available from the judge quickstart):

    npm run verify:contract-source

This verifies the exact contract sources, manifests, locks, native harness sources, pinned hash constant and recorded public storage. It outputs JSON with sourceInputsVerified true and sourceToDeployedWasmByteMatchVerified false. No Rust tooling, chain calls, keys, transaction or installation is required for this check.

## 2. Build and test in a supported Rust environment

The documented source requirement is Rust 1.96 or newer. Rust 1.96.0 is a precise starting point for reproduction, **not** a claim that this was the historical compiler used to deploy. Use a compatible normally installed and authorized toolchain. If Rust 1.96.0 and wasm32v1-none are missing, obtain the toolchain/target through the ordinary trusted Rust installation process in an authorized environment first.

Record exact compiler/host details and target:

    rustc +1.96.0 -Vv
    cargo +1.96.0 -V
    rustup target list --installed --toolchain 1.96.0

The listed targets must include wasm32v1-none. From the source root:

    cd baseline
    cargo +1.96.0 build --locked --release --target wasm32v1-none --target-dir target
    cargo +1.96.0 test --locked --manifest-path native-harness/Cargo.toml

The release profile (size optimization, overflow checks, panic abort, single codegen unit, LTO, symbol stripping) is part of the pinned Cargo.toml. Do not change dependencies, profile, target, source or compiler flags and call it a byte-identical rebuild. If dependency downloads are unavailable, use the normal trusted package cache, retain the locks and rerun with --offline in a prepared environment; do not silently switch versions.

The harness imports the freshly built target/wasm32v1-none/release/roundclose_bounded.wasm and exercises the contract on an isolated local Soroban ledger. The pure math regression suite can also run locally:

    rustc +1.96.0 --test -O --edition=2021 tests/math.rs -o target/roundclose-math-tests
    target/roundclose-math-tests

Return to the source root, then compare the locally built WASM against the observed Testnet code hash:

    cd ..
    npm run verify:contract-wasm

The checker accepts only baseline/target/wasm32v1-none/release/roundclose_bounded.wasm, a regular non-symlink WASM file with the correct magic/version and exact SHA256. If the artifact is absent, invalid or mismatched, the command exits nonzero and reports no match. If the hash matches, it records localWasmMatchesObservedCodeHash true for the local artifact only. It retains sourceToDeployedWasmByteMatchVerified false and sourceBuildProvenanceIndependentlyChecked false because the checker cannot establish whether the artifact was freshly built from these sources or copied. Report the independently witnessed compiler/target build, matching hash and actual native test results together to establish reproduction. This local check never deploys, funds, signs or transmits a transaction.

A compiler/version mismatch can yield different WASM bytes even when local behavior passes. Preserve the differing hash and report "fresh build behavior passed, deployed byte match not reproduced" until a matching build is actually demonstrated. Do not advertise a different byte hash as the existing contract code.

## 3. Evidence boundary

The earlier genuine Testnet operator outcome was 0.6 test XLM clear payout while a held award remained unresolved, 0.3 refund to the immutable sponsor after cutoff, zero committed residual. A separate ordinary round was genuinely deployed and funded with 0.9 test XLM; no live held-award receipt was verified for this revision. Both histories are recorded and distinct.

At export time Cargo and rustc were unavailable in the cloud test environment. No fresh WASM rebuild, native harness rerun or source-to-deployed byte-match occurred during these latest checks. The source archive pins and local JS/XDR evidence checks are verified, but they do not replace a native toolchain reproduction. Do not infer production audit, user adoption, reviewer fairness or complete live wallet lifecycle.
