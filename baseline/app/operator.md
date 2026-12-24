# Local grant operator worksheet

From a pinned install: `node app/server.cjs`, then choose **Organizer worksheet** from `http://127.0.0.1:8721/`. For the worksheet alone, `node app/operator-server.cjs` still serves `http://127.0.0.1:4315/organizer`.
Run `node --test app/operator.test.cjs` for the model and local HTTP entry checks.

Import two to sixteen grants, configure three distinct reviewer accounts and cutoffs,
and assign one row to hold. Review the base allocation, which amount would wait for
a decision, and the fixed capped redistribution preview. The example uses fictional
addresses, not spendable or payable accounts. The worksheet never labels imported
data as paid or signs, stores, submits, or broadcasts anything.

The validation deliberately targets standard Stellar G accounts and a stated
seven-decimal test token contract. It does not inspect trustlines, token decimals,
account ownership, network TTL, or balances. The planning ledger comes from the
form, not from a network. The contract and a separate Testnet check remain
authoritative before any live policy creation, funding, or payment claim.


## Resume a draft later

After a valid preview, open **Copy saved draft JSON** and keep a private copy.
It includes the original grant labels and public addresses. On a later visit,
choose **Reopen saved draft**, paste that draft JSON, and click **Reopen draft**.
The worksheet checks the terms again and does not save them to the app.

This restores draft allocations only, not a deployed round, funding, or
payout evidence. The sample stays fictional. Do not paste wallet requests,
credentials, or the separate policy inspection JSON.
