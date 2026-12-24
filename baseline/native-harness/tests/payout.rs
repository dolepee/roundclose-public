use roundclose_host_tests::{Decision, Policy, RoundCloseClient};
use soroban_sdk::{testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token, Address, Env, IntoVal, String, Vec};
const WASM: &[u8] = include_bytes!("../../target/wasm32v1-none/release/roundclose_bounded.wasm");
struct Fixture {
    e: Env, sponsor: Address, asset: Address, contract: Address, people: [Address; 4],
    reviewers: [Address; 3], decision_end: u32, claim_end: u32,
}
impl Fixture {
    fn new(unreceivable: bool) -> Self {
        let e = Env::default();
        let sponsor = Address::generate(&e);
        let issuer = Address::generate(&e);
        let asset = e.register_stellar_asset_contract_v2(issuer).address();
        let mut people = core::array::from_fn(|_| Address::generate(&e));
        if unreceivable {
            people[3] = Address::from_string(&String::from_str(
                &e, "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
            ));
        }
        let reviewers = core::array::from_fn(|_| Address::generate(&e));
        let now = e.ledger().sequence();
        let decision_end = now + 20;
        let claim_end = now + 80;
        let p = Policy {
            sponsor: sponsor.clone(), asset: asset.clone(),
            recipients: Vec::from_array(&e,people.clone()),
            baseline: Vec::from_array(&e,[100,120,140,180]),
            reviewers: Vec::from_array(&e,reviewers.clone()),
            dispute: 2, recipient_cap: 300, decision_end, claim_end,
        };
        let contract = e.register(WASM,(p,));
        let f = Fixture {e,sponsor,asset,contract,people,reviewers,decision_end,claim_end};
        f.e.mock_all_auths();
        token::StellarAssetClient::new(&f.e,&f.asset).mint(&f.sponsor,&600);
        f.e.set_auths(&[]);
        assert!(f.client().try_fund().is_err());
        f.e.mock_all_auths();
        assert_eq!(f.client().fund(),540);
        f.e.set_auths(&[]);
        f
    }
    fn client(&self) -> RoundCloseClient<'_> { RoundCloseClient::new(&self.e,&self.contract) }
    fn ledger(&self,n:u32) { self.e.ledger().with_mut(|li| li.sequence_number=n); }
    fn balance(&self,x:&Address)->i128 { token::TokenClient::new(&self.e,&self.asset).balance(x) }
    fn cast(&self,i:usize,yes:bool)->Decision {
        let voter = &self.reviewers[i];
        let action=if yes {"approve"} else {"reject"};
        let invocation=MockAuthInvoke{contract:&self.contract,fn_name:action,args:(voter.clone(),).into_val(&self.e),sub_invokes:&[]};
        let auths=[MockAuth {address:voter,invoke:&invocation}];
        let client=self.client().mock_auths(&auths);
        if yes {client.approve(voter)} else {client.reject(voter)}
    }
}

#[test]
fn binary_pays_cleared_fixed_awards_before_votes_and_only_redistributes_the_slice() {
    let f=Fixture::new(false);let c=f.client();
    assert!(c.try_claim_base(&2).is_err());
    assert!(c.try_claim_tranche(&2).is_err());
    assert!(c.try_reject(&f.reviewers[0]).is_err());
    let (_,initial,bonuses,total)=c.inspect();assert_eq!(total,540);
    assert_eq!(initial.total_paid,0);
    for (i,x) in [(0,100),(1,120),(3,180)] {
        assert_eq!(c.claim_base(&i),x);
        assert_eq!(f.balance(&f.people[i as usize]),i128::from(x));
    }
    assert_eq!(f.balance(&f.contract),140);
    assert_eq!(c.inspect().1.decision,Decision::Pending);
    assert_eq!(f.cast(0,false),Decision::Pending);
    assert_eq!(c.inspect().1.rejections,1);
    assert!(c.try_approve(&f.reviewers[0]).is_err());
    assert!(c.try_claim_tranche(&0).is_err());
    assert!(c.try_reject(&f.reviewers[0]).is_err());
    assert_eq!(f.cast(1,false),Decision::Rejected);
    assert!(c.try_claim_tranche(&2).is_err());
    assert_eq!(f.balance(&f.people[2]),0);
    let mut bonuses_paid=0u64;
    for (i,x) in [(0,100u64),(1,120),(3,180)] {
        let amount=bonuses.get(i).unwrap();
        bonuses_paid+=c.claim_tranche(&i);
        assert_eq!(f.balance(&f.people[i as usize]),i128::from(x+amount));
        assert!(c.try_claim_tranche(&i).is_err());
        assert!(c.try_claim_base(&i).is_err());
    }
    assert_eq!(bonuses_paid,140);
    assert_eq!(f.balance(&f.contract),0);
    assert_eq!(c.inspect().1.total_paid,540);
    assert_eq!(f.balance(&f.sponsor),60);
}

#[test]
fn binary_approval_cannot_redirect_and_missing_destination_keeps_its_unpaid_bit() {
    let f=Fixture::new(true);let c=f.client();
    assert_eq!(c.claim_base(&0),100);
    assert!(c.try_claim_base(&3).is_err());
    assert_eq!(c.inspect().1.base_paid,1);
    assert_eq!(c.claim_base(&1),120);
    assert_eq!(f.balance(&f.contract),320);
    assert_eq!(f.cast(0,true),Decision::Pending);
    assert_eq!(f.cast(2,true),Decision::Approved);
    assert!(c.try_claim_tranche(&0).is_err());
    assert_eq!(c.claim_tranche(&2),140);
    assert_eq!(f.balance(&f.people[2]),140);
    assert_eq!(f.balance(&f.contract),180);
    assert!(c.try_claim_tranche(&2).is_err());
    assert!(c.try_close().is_err());
    f.ledger(f.claim_end+1);
    assert_eq!(c.close(),180);
    assert_eq!(f.balance(&f.sponsor),240);
    assert_eq!(c.inspect().1.total_paid+c.inspect().1.total_refunded,540);
    assert!(c.try_close().is_err());
}

#[test]
fn binary_expiry_refunds_only_tranche_without_signer_and_fixed_payments_continue() {
    let f=Fixture::new(false);let c=f.client();
    assert!(c.try_expire_dispute().is_err());
    f.ledger(f.decision_end+1);
    assert_eq!(c.expire_dispute(),140);
    assert!(c.try_expire_dispute().is_err());
    assert_eq!(c.inspect().1.decision,Decision::Expired);
    assert_eq!(f.balance(&f.sponsor),200);
    assert_eq!(c.claim_base(&3),180);
    assert_eq!(f.balance(&f.people[3]),180);
    assert!(c.try_claim_tranche(&2).is_err());
    f.ledger(f.claim_end+1);
    assert!(c.try_claim_base(&0).is_err());
    assert_eq!(c.close(),220);
    let (_,state,_,p)=c.inspect();
    assert!(state.closed);
    assert_eq!(state.total_paid+state.total_refunded,p);
    assert_eq!(f.balance(&f.sponsor),420);
    assert_eq!(f.balance(&f.contract),0);
}
