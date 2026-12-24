'use strict';

// Offline acceptance candidate only. The host must obtain "m" through the
// organizer's verified Testnet attachment, not from a client-supplied object.
const { Address, Asset, Contract, Networks, StrKey, TransactionBuilder, scValToNative, xdr } = require('@stellar/stellar-sdk');
const { accounting } = require('./round-accounting.cjs');
const HASH = /^[a-f0-9]{64}$/;
const stop = message => { throw new Error(message); };
function scope(m) {
 const a = accounting(m);
 if (!m.state.funded || !StrKey.isValidContract(m.id) || !StrKey.isValidEd25519PublicKey(m.policy.sponsor) ||
     m.policy.recipients.some(x => !StrKey.isValidEd25519PublicKey(x)) ||
     !StrKey.isValidEd25519PublicKey(m.asset?.issuer) || m.asset.code !== 'RCUSD' ||
     m.asset.sac !== m.policy.asset || m.asset.sac !== new Asset('RCUSD', m.asset.issuer).contractId(Networks.TESTNET))
  stop('Exact funded Testnet round is required');
 return a;
}
const bit = (mask, i) => Boolean(mask & (1 << i));
function expect(m, a, lane, i) {
 if (lane === 'expire_dispute' && i === undefined)
  return { method: lane, destination: m.policy.sponsor, amount: a.held };
 if (!Number.isInteger(i) || i < 0 || i >= a.base.length) stop('Choose an exact payout row');
 let amount;
 if (lane === 'claim_base' && i !== a.contested) amount = a.base[i];
 if (lane === 'claim_tranche' && a.approved && i === a.contested) amount = a.held;
 if (lane === 'claim_tranche' && a.rejected && i !== a.contested) amount = a.bonus[i];
 if (!amount) stop('This lane has no exact payable award for this row');
 return { method: lane, index: i, destination: m.policy.recipients[i], amount };
}
function payoutOperation(m, lane, i) {
 const a = scope(m), p = expect(m, a, lane, i), s = m.state;
 if (lane === 'expire_dispute'
  ? s.closed || !a.pending || m.ledger <= m.policy.decision_end || m.ledger > m.policy.claim_end
  : !a.claimable || bit(lane === 'claim_base' ? s.base_paid : s.tranche_paid, i))
  stop('The current round does not allow that action');
 const op = new Contract(m.id).call(p.method, ...(p.index === undefined ? [] : [xdr.ScVal.scvU32(p.index)]));
 return { ...p, operationXdr: op.toXDR('base64'), status: 'unsigned-operation-only' };
}
function assetTransfers(meta, m) {
 const events = meta.events?.contractEventsXdr;
 if (!Array.isArray(events)) stop('Exact Stellar Asset Contract transfer evidence is required');
 return events.flat().flatMap(e => {
  if (e.type?.name !== 'contract' || !e.contractId || StrKey.encodeContract(e.contractId.value) !== m.asset.sac) return [];
  const v = e.body.v0;
  if (!v) return [];
  const [tag, from, to, assetName] = v.topics.map(scValToNative);
  if (tag !== 'transfer') return [];
  const data = scValToNative(v.data), amount = typeof data === 'bigint' ? data : data?.amount;
  return [{ from, to, assetName, amount }];
 });
}
function checkPayoutReceipt(m, lane, i, hash, meta) {
 const a = scope(m), p = expect(m, a, lane, i);
 const fund = m.receipts?.find(r => r.label === 'fund Custom' && r.status === 'SUCCESS');
 if (!fund || !HASH.test(fund.hash) || !Number.isSafeInteger(fund.ledger) ||
     !HASH.test(hash ?? '') || hash === fund.hash || meta?.status !== 'SUCCESS' ||
     !Number.isSafeInteger(meta.ledger) || meta.ledger < fund.ledger || meta.ledger > m.ledger ||
     (meta.txHash != null && meta.txHash !== hash) || !meta.envelopeXdr || !meta.returnValue)
  stop('The receipt is not confirmed for this funded round');
 const env = typeof meta.envelopeXdr === 'string' ? meta.envelopeXdr : meta.envelopeXdr.toXDR('base64');
 const tx = TransactionBuilder.fromXDR(env, Networks.TESTNET);
 const [o] = tx.operations;
 const op = o?.func?.invokeContract, args = op?.args;
 const method = op && Buffer.from(op.functionName.bytes).toString('utf8');
 if (tx.innerTransaction || Buffer.from(tx.hash()).toString('hex') !== hash || tx.operations.length !== 1 ||
     !op || o.source || method !== p.method || Address.fromScAddress(op.contractAddress).toString() !== m.id ||
     (p.index === undefined ? args.length !== 0 : args.length !== 1 || args[0].type !== 'scvU32' || scValToNative(args[0]) !== p.index))
  stop('Receipt action or round does not match');
 const stateMatches = lane === 'expire_dispute'
  ? a.expired && a.refunded >= p.amount && meta.ledger > m.policy.decision_end
  : meta.ledger <= m.policy.claim_end && bit(lane === 'claim_base' ? m.state.base_paid : m.state.tranche_paid, i);
 if (!stateMatches) stop('Receipt and current round accounting do not agree');
 const [move, ...other] = assetTransfers(meta, m);
 if (!move || other.length || move.from !== m.id || move.to !== p.destination ||
     move.assetName !== 'RCUSD:' + m.asset.issuer || move.amount !== p.amount ||
     meta.returnValue.type !== 'scvU64' || scValToNative(meta.returnValue) !== p.amount)
  stop('Receipt transfer does not match the fixed asset, destination and amount');
 return { ...p, hash, ledger: meta.ledger, paid: a.paid, refunded: a.refunded, remaining: a.remaining };
}
module.exports = { payoutOperation, checkPayoutReceipt };

// Requests to the injected API are read/simulate only. No signing or sending.
const { rpc } = require('@stellar/stellar-sdk');
const MAX_FEE_STROOPS = 1000000n; // 0.1 test XLM
async function prepareSettlement(api, m, op, source) {
 if (!StrKey.isValidEd25519PublicKey(source) || source === m.policy.sponsor)
  stop('Enter the public Testnet address of a recipient or independent relay, not the sponsor');
 if ((await api.getNetwork())?.passphrase !== Networks.TESTNET)
  stop('Current Stellar Testnet could not be verified');
 const account = await api.getAccount(source);
 if (account?.accountId() !== source) stop('Source account could not be verified');
 const operation = xdr.Operation.fromXDR(op.operationXdr, 'base64');
 const tx = new TransactionBuilder(account,{fee:'1000',networkPassphrase:Networks.TESTNET}).setTimeout(120)
  .addOperation(operation).build();
 const simulated = await api.simulateTransaction(tx);
 if (simulated?.restorePreamble || !rpc.Api.isSimulationSuccess(simulated) ||
     simulated.latestLedger !== m.ledger || simulated.result?.retval?.type !== 'scvU64' ||
     scValToNative(simulated.result.retval) !== op.amount || !Array.isArray(simulated.result.auth) ||
     simulated.result.auth.length !== 0)
  stop('Testnet did not verify this payment on the same fresh ledger. No transaction was sent; check the round and retry the preview only');
 const prepared = rpc.assembleTransaction(tx,simulated).build();
 const fee = BigInt(prepared.fee);
 const env = xdr.TransactionEnvelope.fromXDR(prepared.toXDR(),'base64');
 const actual = env.type==='envelopeTypeTx'?env.v1.tx.operations:null;
 if (prepared.source !== source || prepared.sequence !== tx.sequence ||
     prepared.timeBounds?.maxTime !== tx.timeBounds?.maxTime || prepared.signatures.length ||
     !actual || actual.length !== 1 || actual[0].sourceAccount != null ||
     actual[0].body.type !== 'invokeHostFunction' ||
     actual[0].body.invokeHostFunctionOp.hostFunction.toXDR('base64') !== operation.body.invokeHostFunctionOp.hostFunction.toXDR('base64') ||
     actual[0].body.invokeHostFunctionOp.auth.length !== 0 ||
     fee < 100n || fee > MAX_FEE_STROOPS)
  stop('Unsigned envelope did not match the verified action and fee cap. Nothing was sent');
 return {...op,source,fee,expires:new Date(Number(prepared.timeBounds.maxTime)*1000).toISOString(),
  hash:Buffer.from(prepared.hash()).toString('hex'),unsigned:prepared.toXDR()};
}
module.exports.prepareSettlement=prepareSettlement;
module.exports.preparePayout=(api,m,lane,i,source)=>prepareSettlement(api,m,payoutOperation(m,lane,i),source);
