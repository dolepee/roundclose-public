'use strict';

const { createHash } = require('node:crypto');
const { StrKey } = require('@stellar/stellar-sdk');

const U64 = (1n << 64n) - 1n;
const U32 = 4_294_967_295;
const SCALE = 10_000_000n;
const SCHEMA = 'name,address,amount,lane';
const DRAFT_SCHEMA = 'roundclose/organizer-draft/v1';
const DRAFT_LIMIT = 32_768;
const own = Object.hasOwn;
const digest = value => createHash('sha256').update(value).digest();
const fixtureAccount = label => StrKey.encodeEd25519PublicKey(digest('roundclose-fictional:' + label));
const exampleAsset = StrKey.encodeContract(digest('roundclose-fictional:RCUSD'));
const sample = {
  title: 'River District Repair Fund', asset: exampleAsset, sponsor: fixtureAccount('sponsor'),
  cap: '1250', now: '6200000', decision: '6200600', claim: '6201200',
  reviewer1: fixtureAccount('reviewer 1'), reviewer2: fixtureAccount('reviewer 2'), reviewer3: fixtureAccount('reviewer 3'),
  csv: [SCHEMA, ...[
    ['Bicycle Repair Co-op', '1000', 'clear'], ['Community Tool Room', '850', 'clear'],
    ['Weekend Fix Club', '650', 'hold'], ['North Ward Makers', '700', 'clear'],
  ].map(([name, amount, lane]) => [name, fixtureAccount(name), amount, lane].join(','))].join('\n'),
};
const keys = Object.keys(sample);
// These fields are draft text or public addresses, never credentials. Check known
// values after form or JSON decoding, before they can be rendered or exported.
const credentialLike=/S[A-Z2-7]{55}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
function draftCredentialFields(values){
  return keys.filter(k=>typeof values?.[k]==='string'&&credentialLike.test(values[k]));
}
const blank = () => Object.fromEntries(keys.map(k => [k, k === 'csv' ? SCHEMA + '\n' : '']));

function units(value) {
  if (!/^(0|[1-9]\d{0,12})(?:\.\d{1,7})?$/.test(value)) return null;
  const [whole, frac = ''] = value.split('.');
  const n = BigInt(whole) * SCALE + BigInt(frac.padEnd(7, '0'));
  return n > 0n && n <= U64 ? n : null;
}
function tokens(value) {
  const n = BigInt(value);
  const decimals = String(n % SCALE).padStart(7, '0').replace(/0+$/, '');
  return new Intl.NumberFormat('en-US').format(n / SCALE) + (decimals ? '.' + decimals : '');
}
function lineCells(row) {
  const cells = [];
  let current = '', opening = false, closing = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (opening) {
      if (ch === '"' && row[i + 1] === '"') { current += '"'; ++i; }
      else if (ch === '"') { opening = false; closing = true; }
      else current += ch;
    } else if (ch === ',') {
      cells.push(current.trim()); current = ''; closing = false;
    } else if (ch === '"' && current.trim() === '' && !closing) {
      opening = true; current = '';
    } else if (ch === '"' || (closing && !/\s/.test(ch))) {
      throw new Error('Use CSV quotes only around a whole field.');
    } else {
      current += ch;
    }
  }
  if (opening) throw new Error('Close the quoted field on the same line.');
  cells.push(current.trim());
  return cells;
}

// Preview only. Contract remains authoritative. Integer units and immutable CSV row order
// mirror src/math.rs for cap saturation and largest-remainder tie breaks.
function bonuses(base, dispute, cap) {
  let remain = base[dispute];
  let active = base.map((_, i) => i).filter(i => i !== dispute);
  const out = base.map(() => 0n);
  if (active.reduce((sum, i) => sum + cap - base[i], 0n) < remain) return null;
  while (remain) {
    const weights = active.reduce((sum, i) => sum + base[i], 0n);
    if (!weights) return null;
    const capped = active.filter(i => remain * base[i] >= (cap - base[i]) * weights);
    if (capped.length) {
      for (const i of capped) { out[i] = cap - base[i]; remain -= out[i]; }
      active = active.filter(i => !capped.includes(i));
      continue;
    }
    const fractions = active.map(i => {
      const scaled = remain * base[i];
      out[i] = scaled / weights;
      return { i, rem: scaled % weights };
    }).sort((a, b) => a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1);
    const dust = Number(remain - active.reduce((sum, i) => sum + out[i], 0n));
    for (let i = 0; i < dust; i++) out[fractions[i].i]++;
    remain = 0n;
  }
  return out;
}

function inspectDraft(values) {
  const data = blank(), errors = [];
  for (const k of keys) if (own(values, k)) data[k] = String(values[k]).trim();
  const problem = (field, message) => errors.push({ field, message });
  const unsafe=draftCredentialFields(data);
  if(unsafe.length){
    const empty=blank();
    for(const k of unsafe){
      data[k]=empty[k];
      problem(k,'Use only public addresses and draft text. A possible credential was not kept.');
    }
    return {data,errors,preview:null};
  }
  if (data.title.length < 2 || data.title.length > 80) problem('title', 'Enter a round name of 2 to 80 characters.');
  if (!StrKey.isValidContract(data.asset)) problem('asset', 'Use a checksum-valid Stellar C contract address for the seven-decimal test token.');
  if (!StrKey.isValidEd25519PublicKey(data.sponsor)) problem('sponsor', 'Use a checksum-valid Stellar G address for the organizer.');
  const reviewers = ['reviewer1', 'reviewer2', 'reviewer3'].map(k => data[k]);
  const reviewSet = new Set();
  reviewers.forEach((value, i) => {
    const field = 'reviewer' + (i + 1);
    if (!StrKey.isValidEd25519PublicKey(value)) problem(field, 'Reviewer ' + (i + 1) + ' needs a checksum-valid Stellar G address.');
    else {
      if (reviewSet.has(value)) problem(field, 'Reviewer ' + (i + 1) + ' must use a distinct account.');
      if (value === data.sponsor) problem(field, 'The organizer cannot also be a reviewer.');
      reviewSet.add(value);
    }
  });
  const cap = units(data.cap);
  if (cap === null) problem('cap', 'Enter a positive cap with no more than seven decimal places.');
  function ledger(field, label) {
    const raw = data[field];
    if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > U32) { problem(field, label + ' must be a positive 32-bit ledger number.'); return null; }
    return Number(raw);
  }
  const now = ledger('now', 'Planning ledger'), decision = ledger('decision', 'Decision cutoff'), claim = ledger('claim', 'Claim cutoff');
  if (now && decision && decision <= now) problem('decision', 'Decision cutoff must be after the planning ledger.');
  if (decision && claim && claim <= decision) problem('claim', 'Claim cutoff must be after the decision cutoff.');
  if (now && claim && claim - now > U32 - 120_960) problem('claim', 'Claim cutoff leaves no room for the contract restoration buffer.');

  const lines = data.csv.split(/\r\n|\r|\n/);
  if (data.csv.length > 8_192) problem('csv', 'Keep the grant CSV under 8 KB.');
  if (lines[0]?.replace(/^\uFEFF/, '').toLowerCase() !== SCHEMA) problem('csv', 'CSV line 1 must be ' + SCHEMA + '.');
  if (lines.length < 3 || lines.length > 17) problem('csv', 'Import between 2 and 16 grant rows, plus the header.');
  const recipients = new Set(), grants = [];
  for (let i = 1; i < Math.min(lines.length, 17); i++) {
    let cells;
    try { cells = lineCells(lines[i]); } catch (e) { problem('csv', 'Line ' + (i + 1) + ': ' + e.message); continue; }
    const [name, address, raw, lane] = cells;
    const fail = message => problem('csv', 'Line ' + (i + 1) + ': ' + message);
    if (cells.length !== 4) { fail('Use exactly four CSV fields.'); continue; }
    if (!name || name.length > 80) fail('Enter a recipient name of 1 to 80 characters.');
    if (!StrKey.isValidEd25519PublicKey(address)) fail('Use a checksum-valid Stellar G address.');
    else {
      if (recipients.has(address)) fail('This recipient address appeared earlier.');
      if (reviewSet.has(address) || address === data.sponsor) fail('A recipient cannot also organize or review the round.');
      recipients.add(address);
    }
    const amount = units(raw);
    if (amount === null) fail('Enter a positive amount with no more than seven decimal places.');
    if (cap !== null && amount !== null && amount > cap) fail('Amount exceeds the recipient cap.');
    if (lane !== 'clear' && lane !== 'hold') fail('Lane must be clear or hold; paid is never an import status.');
    grants.push({ name, address, amount, lane });
  }
  const heldRows = grants.filter(x => x.lane === 'hold');
  if (heldRows.length !== 1) problem('csv', 'Mark exactly one grant hold; all other grants must say clear.');
  if (errors.length) return { data, errors, preview: null };
  const amounts = grants.map(x => x.amount);
  const total = amounts.reduce((a, b) => a + b, 0n);
  if (total > U64) problem('csv', 'Reduce amounts; the combined pool exceeds the contract limit.');
  const dispute = grants.findIndex(x => x.lane === 'hold');
  const extra = bonuses(amounts, dispute, cap);
  if (!extra) problem('cap', 'The cleared rows lack room under the cap to receive the held amount if rejected.');
  if (errors.length) return { data, errors, preview: null };
  const policy = {
    sponsor: data.sponsor, asset: data.asset, recipients: grants.map(x => x.address), baseline: amounts.map(String),
    reviewers, dispute, recipient_cap: String(cap), decision_end: decision, claim_end: claim,
  };
  return { data, errors, preview: {
    title: data.title, policy, held: amounts[dispute], total, queued: total - amounts[dispute], paid: 0n,
    grants: grants.map((grant, i) => ({ ...grant, bonus: extra[i] })),
  } };
}

const fixtureAddresses = new Set([
  sample.sponsor, sample.reviewer1, sample.reviewer2, sample.reviewer3,
  ...sample.csv.split('\n').slice(1).map(row => row.split(',')[1]),
]);
function draftProvenance(policy) {
  return policy.asset === sample.asset ||
    [policy.sponsor, ...policy.reviewers, ...policy.recipients].some(a => fixtureAddresses.has(a))
    ? 'fictional-example' : 'entered-draft';
}
function plannerInput(data) {
  const checked = inspectDraft(data);
  if (!checked.preview) return null;
  return { schema: DRAFT_SCHEMA, provenance: draftProvenance(checked.preview.policy), fields: checked.data };
}
const hasExactKeys = (obj, expected) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === expected.length && expected.every(k => own(obj, k));
function reopenDraft(raw) {
  const invalid = { data: blank(), draftError: 'Paste the saved draft JSON from the worksheet, not policy JSON or a wallet request.' };
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > DRAFT_LIMIT) return invalid;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return invalid; }
  if (!hasExactKeys(parsed, ['schema', 'provenance', 'fields']) ||
      parsed.schema !== DRAFT_SCHEMA || !['fictional-example', 'entered-draft'].includes(parsed.provenance) ||
      !hasExactKeys(parsed.fields, keys) || keys.some(k => typeof parsed.fields[k] !== 'string')) return invalid;
  const result = inspectDraft(parsed.fields);
  if (!result.preview) return result;
  // Never use pasted provenance as proof or let it turn a sample into an entered draft.
  if (draftProvenance(result.preview.policy) !== parsed.provenance)
    return { data: blank(), draftError: 'The saved draft label does not match its addresses. Return to the worksheet and copy it again.' };
  return { ...result, mode: 'reopened' };
}
module.exports = { blank, sample, inspectDraft, draftCredentialFields, draftProvenance, plannerInput, reopenDraft, DRAFT_LIMIT, tokens, units, deterministicRejectedBonus: bonuses };
