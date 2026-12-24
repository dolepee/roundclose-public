//! Local Soroban-host acceptance of the built-in native XLM SAC, not a credit
//! token, wallet, remote Testnet receipt, or public RoundClose route.
use roundclose_host_tests::{Decision, Policy, RoundCloseClient, State};
use soroban_sdk::{
    testutils::{AuthorizedFunction, AuthorizedInvocation, EnvTestConfig, Events, Ledger},
    token, xdr, Address, Bytes, Env, FromVal, IntoVal, String as SorobanString, Symbol, TryFromVal,
    TryIntoVal, Val, Vec,
};
use std::rc::Rc;

const WASM: &[u8] = include_bytes!("../../target/wasm32v1-none/release/roundclose_bounded.wasm");
const TESTNET: &[u8] = b"Test SDF Network ; September 2015";
const NATIVE_SAC: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const XLM: i128 = 10_000_000;
const START_SPONSOR: i128 = 10 * XLM;
const START_RECIPIENT: i128 = 2 * XLM;
const CLEAR: u64 = 6_000_000;
const HELD: u64 = 2_000_000;
const UNCLAIMED: u64 = 1_000_000;
const POOL: u64 = CLEAR + HELD + UNCLAIMED;

// Synthetic classic ledger entries. The fixed bytes stand for public account
// identifiers only. No key generation, signatures, RPC, funds or trustlines.
fn fixture_account(e: &Env, marker: u8, balance: i128) -> Address {
    let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
        [marker; 32],
    )));
    let key = Rc::new(xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
        account_id: id.clone(),
    }));
    let entry = Rc::new(xdr::LedgerEntry {
        last_modified_ledger_seq: e.ledger().sequence(),
        data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: id.clone(),
            balance: i64::try_from(balance).unwrap(),
            seq_num: xdr::SequenceNumber(0),
            num_sub_entries: 0,
            inflation_dest: None,
            flags: 0,
            home_domain: Default::default(),
            thresholds: xdr::Thresholds([1, 1, 1, 1]),
            signers: Default::default(),
            ext: xdr::AccountEntryExt::V0,
        }),
        ext: xdr::LedgerEntryExt::V0,
    });
    e.host().add_ledger_entry(&key, &entry, None).unwrap();
    Address::try_from_val(e, &xdr::ScAddress::Account(id)).unwrap()
}

struct Fixture {
    e: Env,
    sponsor: Address,
    asset: Address,
    round: Address,
    people: [Address; 3],
    reviewers: [Address; 3],
    decision_end: u32,
    claim_end: u32,
}
impl Fixture {
    fn new() -> Self {
        let e = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let network_id = e
            .crypto()
            .sha256(&Bytes::from_slice(&e, TESTNET))
            .to_array();
        e.ledger().with_mut(|info| {
            info.network_id = network_id;
            info.sequence_number = 1000;
            info.base_reserve = 5_000_000;
        });
        let asset: Address = e
            .host()
            .invoke_function(xdr::HostFunction::CreateContract(xdr::CreateContractArgs {
                contract_id_preimage: xdr::ContractIdPreimage::Asset(xdr::Asset::Native),
                executable: xdr::ContractExecutable::StellarAsset,
            }))
            .unwrap()
            .try_into_val(&e)
            .unwrap();
        assert_eq!(asset, Address::from_str(&e, NATIVE_SAC));
        let sponsor = fixture_account(&e, 1, START_SPONSOR);
        let people = core::array::from_fn(|i| fixture_account(&e, 10 + i as u8, START_RECIPIENT));
        let reviewers = core::array::from_fn(|i| fixture_account(&e, 20 + i as u8, 2 * XLM));
        let decision_end = e.ledger().sequence() + 20;
        let claim_end = e.ledger().sequence() + 80;
        let p = Policy {
            asset: asset.clone(),
            sponsor: sponsor.clone(),
            recipients: Vec::from_array(&e, people.clone()),
            reviewers: Vec::from_array(&e, reviewers.clone()),
            baseline: Vec::from_array(&e, [CLEAR, HELD, UNCLAIMED]),
            dispute: 1,
            recipient_cap: XLM as u64,
            decision_end,
            claim_end,
        };
        let round = e.register(WASM, (p,));
        let f = Self {
            e,
            sponsor,
            asset,
            round,
            people,
            reviewers,
            decision_end,
            claim_end,
        };
        assert_eq!(token::TokenClient::new(&f.e, &f.asset).decimals(), 7);
        assert_eq!(f.balance(&f.sponsor), START_SPONSOR);
        assert_eq!(f.balance(&f.round), 0);
        assert!(f.client().try_fund().is_err());
        assert!(!f.client().inspect().1.funded);
        assert_eq!(f.balance(&f.sponsor), START_SPONSOR);
        // Real classic account entries use the host's authorization recorder
        // rather than MockAuth, which registers a mock contract at a C address.
        // Check the precise recording, not merely that a mocked call succeeded.
        f.e.mock_all_auths();
        assert_eq!(f.client().fund(), POOL);
        f.assert_native_transfers(&[(&f.sponsor, &f.round, POOL)]);
        assert_eq!(
            f.e.auths(),
            std::vec![(
                f.sponsor.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        f.round.clone(),
                        Symbol::new(&f.e, "fund"),
                        Vec::new(&f.e)
                    )),
                    sub_invocations: std::vec![AuthorizedInvocation {
                        function: AuthorizedFunction::Contract((
                            f.asset.clone(),
                            Symbol::new(&f.e, "transfer"),
                            (f.sponsor.clone(), f.round.clone(), i128::from(POOL)).into_val(&f.e)
                        )),
                        sub_invocations: std::vec![],
                    }],
                }
            )]
        );
        f.e.set_auths(&[]);
        assert!(f.client().try_fund().is_err());
        f.reconcile(0, 0, POOL);
        f
    }

    fn client(&self) -> RoundCloseClient<'_> {
        RoundCloseClient::new(&self.e, &self.round)
    }
    fn balance(&self, address: &Address) -> i128 {
        token::TokenClient::new(&self.e, &self.asset).balance(address)
    }
    fn ledger(&self, n: u32) {
        self.e.ledger().with_mut(|li| li.sequence_number = n);
    }

    fn approve(&self, i: usize) -> Decision {
        let voter = &self.reviewers[i];
        self.e.mock_all_auths();
        let result = self.client().approve(voter);
        assert_eq!(
            self.e.auths(),
            std::vec![(
                voter.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        self.round.clone(),
                        Symbol::new(&self.e, "approve"),
                        (voter.clone(),).into_val(&self.e)
                    )),
                    sub_invocations: std::vec![],
                }
            )]
        );
        self.e.set_auths(&[]);
        result
    }

    fn reconcile(&self, paid: u64, refunded: u64, remaining: u64) -> State {
        let (p, s, _, funded_pool) = self.client().inspect();
        assert!(s.funded);
        assert_eq!(p.asset, self.asset);
        assert_eq!(funded_pool, POOL);
        assert_eq!((s.total_paid, s.total_refunded), (paid, refunded));
        assert_eq!(paid + refunded + remaining, funded_pool);
        assert_eq!(self.balance(&self.round), i128::from(remaining));
        assert_eq!(
            self.balance(&self.sponsor),
            START_SPONSOR - i128::from(POOL - refunded)
        );
        s
    }

    fn assert_native_transfers(&self, expected: &[(&Address, &Address, u64)]) {
        let observed = self.e.events().all().filter_by_contract(&self.asset);
        let sc = |v: Val| xdr::ScVal::from_val(&self.e, &v);
        let transfer = sc(Symbol::new(&self.e, "transfer").into_val(&self.e));
        let native = sc(SorobanString::from_str(&self.e, "native").into_val(&self.e));
        assert_eq!(observed.events().len(), expected.len());
        for (event, &(from, to, amount)) in observed.events().iter().zip(expected) {
            let xdr::ContractEventBody::V0(v) = &event.body;
            assert_eq!(
                &v.topics[..],
                &[
                    transfer.clone(),
                    xdr::ScVal::Address(xdr::ScAddress::from(from)),
                    xdr::ScVal::Address(xdr::ScAddress::from(to)),
                    native.clone(),
                ]
            );
            assert_eq!(
                v.data,
                xdr::ScVal::I128(xdr::Int128Parts { hi: 0, lo: amount })
            );
        }
    }

    // Transfer the snapshot into a new local host and rebind addresses there.
    fn reopened(&self) -> (Policy, State, i128) {
        let restored = Env::from_ledger_snapshot(self.e.to_ledger_snapshot());
        let address =
            |a: &Address| Address::try_from_val(&restored, &xdr::ScAddress::from(a)).unwrap();
        let round = address(&self.round);
        let asset = address(&self.asset);
        let (policy, state, _, total) = RoundCloseClient::new(&restored, &round).inspect();
        assert_eq!(total, POOL);
        assert_eq!(policy.asset, asset);
        assert_eq!(policy.sponsor, address(&self.sponsor));
        (
            policy,
            state,
            token::TokenClient::new(&restored, &asset).balance(&round),
        )
    }
}

#[test]
fn native_wasm_pays_clear_first_holds_one_vote_and_closes_with_exact_refund() {
    let f = Fixture::new();
    let c = f.client();
    assert!(c.try_claim_base(&1).is_err());
    assert!(c.try_claim_tranche(&1).is_err());
    assert_eq!(c.claim_base(&0), CLEAR);
    f.assert_native_transfers(&[(&f.round, &f.people[0], CLEAR)]);
    assert!(f.e.auths().is_empty());
    assert_eq!(f.balance(&f.people[0]), START_RECIPIENT + i128::from(CLEAR));
    let s = f.reconcile(CLEAR, 0, HELD + UNCLAIMED);
    assert_eq!(
        (s.approvals, s.rejections, s.decision),
        (0, 0, Decision::Pending)
    );

    assert_eq!(f.approve(0), Decision::Pending);
    assert!(c.try_claim_tranche(&1).is_err());
    assert_eq!(f.balance(&f.people[1]), START_RECIPIENT);
    let (_, pending, remaining) = f.reopened();
    assert_eq!(
        (pending.approvals, pending.decision, remaining),
        (1, Decision::Pending, i128::from(HELD + UNCLAIMED))
    );

    assert!(c.try_approve(&f.reviewers[1]).is_err());
    assert_eq!(f.approve(1), Decision::Approved);
    assert!(c.try_claim_tranche(&0).is_err());
    assert_eq!(c.claim_tranche(&1), HELD);
    f.assert_native_transfers(&[(&f.round, &f.people[1], HELD)]);
    assert!(f.e.auths().is_empty());
    assert_eq!(f.balance(&f.people[1]), START_RECIPIENT + i128::from(HELD));
    assert_eq!(f.balance(&f.people[2]), START_RECIPIENT);
    assert!(c.try_claim_tranche(&1).is_err());
    f.reconcile(CLEAR + HELD, 0, UNCLAIMED);

    f.ledger(f.claim_end);
    assert!(c.try_close().is_err());
    f.ledger(f.claim_end + 1);
    assert_eq!(c.close(), UNCLAIMED);
    f.assert_native_transfers(&[(&f.round, &f.sponsor, UNCLAIMED)]);
    assert!(f.e.auths().is_empty());
    assert!(c.try_close().is_err());
    assert!(c.try_claim_base(&2).is_err());
    let final_state = f.reconcile(CLEAR + HELD, UNCLAIMED, 0);
    assert!(final_state.closed);
    let (policy, reopened, balance) = f.reopened();
    assert_eq!(
        (policy.decision_end, policy.claim_end),
        (f.decision_end, f.claim_end)
    );
    assert_eq!(
        (reopened.total_paid, reopened.total_refunded, balance),
        (CLEAR + HELD, UNCLAIMED, 0)
    );
    assert!(reopened.closed);
    assert_eq!(reopened.decision, Decision::Approved);
}

#[test]
fn native_wasm_returns_only_expired_slice_then_reconciles_remaining_clear_claims() {
    let f = Fixture::new();
    let c = f.client();
    assert_eq!(c.claim_base(&0), CLEAR);
    f.assert_native_transfers(&[(&f.round, &f.people[0], CLEAR)]);
    assert_eq!(f.approve(2), Decision::Pending);
    f.ledger(f.decision_end);
    assert!(c.try_expire_dispute().is_err());
    f.ledger(f.decision_end + 1);
    assert_eq!(c.expire_dispute(), HELD);
    f.assert_native_transfers(&[(&f.round, &f.sponsor, HELD)]);
    assert!(c.try_expire_dispute().is_err());
    assert_eq!(
        f.reconcile(CLEAR, HELD, UNCLAIMED).decision,
        Decision::Expired
    );
    assert_eq!(f.balance(&f.people[1]), START_RECIPIENT);
    assert_eq!(c.claim_base(&2), UNCLAIMED);
    f.assert_native_transfers(&[(&f.round, &f.people[2], UNCLAIMED)]);
    f.ledger(f.claim_end + 1);
    assert_eq!(c.close(), 0);
    f.assert_native_transfers(&[]);
    let state = f.reconcile(CLEAR + UNCLAIMED, HELD, 0);
    assert!(state.closed && state.tranche_expired);
    let (_, reopened, balance) = f.reopened();
    assert_eq!(
        (
            reopened.decision,
            reopened.total_paid,
            reopened.total_refunded,
            balance
        ),
        (Decision::Expired, CLEAR + UNCLAIMED, HELD, 0)
    );
}
