#![no_std]
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, token, Address, Env, Vec};
mod math;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Denied {
    Policy = 1,
    Window = 2,
    State = 3,
    Reviewer = 4,
    AlreadyVoted = 5,
    Claim = 6,
    AlreadyClaimed = 7,
    Capacity = 8,
}

#[contracttype]
#[derive(Clone)]
pub struct Policy {
    pub sponsor: Address,
    pub asset: Address,
    pub recipients: Vec<Address>,
    // Raw token units. Index disputes exactly one fixed member.
    pub baseline: Vec<u64>,
    pub reviewers: Vec<Address>,
    pub dispute: u32,
    pub recipient_cap: u64,
    pub decision_end: u32,
    pub claim_end: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Decision {
    Pending,
    Approved,
    Rejected,
    Expired,
}

#[contracttype]
#[derive(Clone)]
pub struct State {
    pub funded: bool,
    pub decision: Decision,
    pub approvals: u32,
    pub rejections: u32,
    pub base_paid: u32,
    pub tranche_paid: u32,
    pub total_paid: u64,
    pub total_refunded: u64,
    pub tranche_expired: bool,
    pub closed: bool,
}

#[contracttype]
#[derive(Clone)]
enum Key { Policy, State, Bonus, Pool }

#[contract]
pub struct RoundClose;

fn policy(e: &Env) -> Policy { e.storage().instance().get(&Key::Policy).unwrap() }
fn state(e: &Env) -> State { e.storage().instance().get(&Key::State).unwrap() }
fn bonus(e: &Env) -> Vec<u64> { e.storage().instance().get(&Key::Bonus).unwrap() }
fn pool(e: &Env) -> u64 { e.storage().instance().get(&Key::Pool).unwrap() }
fn save(e: &Env, s: &State) { e.storage().instance().set(&Key::State, s); }
fn send(e: &Env, p: &Policy, to: &Address, units: u64) {
    if units != 0 {
        token::TokenClient::new(e, &p.asset)
            .transfer(&e.current_contract_address(), to, &i128::from(units));
    }
}

// Both named actions use the same immutable reviewer set and one-vote mask.
fn cast_review(e: &Env, reviewer: Address, approve: bool) -> Result<Decision, Denied> {
    let p = policy(e);
    let mut s = state(e);
    if !s.funded || s.closed || s.decision != Decision::Pending {
        return Err(Denied::State);
    }
    if e.ledger().sequence() > p.decision_end { return Err(Denied::Window); }
    let index = (0..3).find(|&i| p.reviewers.get(i) == Some(reviewer.clone()))
        .ok_or(Denied::Reviewer)?;
    let bit = 1u32 << index;
    if (s.approvals | s.rejections) & bit != 0 { return Err(Denied::AlreadyVoted); }
    reviewer.require_auth();
    if approve {
        s.approvals |= bit;
        if s.approvals.count_ones() == 2 { s.decision = Decision::Approved; }
    } else {
        s.rejections |= bit;
        if s.rejections.count_ones() == 2 { s.decision = Decision::Rejected; }
    }
    save(e, &s);
    Ok(s.decision)
}

#[contractimpl]
impl RoundClose {
    pub fn __constructor(e: Env, p: Policy) -> Result<(), Denied> {
        let now = e.ledger().sequence();
        let n = p.recipients.len();
        let max_ttl = e.storage().max_ttl();
        // Keep instance/code available past the claim cutoff, with a week-long
        // restoration buffer while remaining below the network TTL maximum.
        let horizon = p.claim_end.checked_sub(now).ok_or(Denied::Window)?;
        let extension = horizon.checked_add(120_960).ok_or(Denied::Window)?;
        if n < 2 || n > math::MAX_ROWS as u32 || p.baseline.len() != n
            || p.dispute >= n || p.reviewers.len() != 3
            || p.decision_end <= now || p.claim_end <= p.decision_end
            || extension > max_ttl {
            return Err(Denied::Policy);
        }
        let mut positions = [0u64; math::MAX_ROWS];
        let mut amount = 0u64;
        for i in 0..n {
            let row = p.recipients.get(i).unwrap();
            if row == e.current_contract_address() || row == p.sponsor {
                return Err(Denied::Policy);
            }
            for j in 0..i {
                if Some(row.clone()) == p.recipients.get(j) {
                    return Err(Denied::Policy);
                }
            }
            let base = p.baseline.get(i).unwrap();
            positions[i as usize] = base;
            amount = amount.checked_add(base).ok_or(Denied::Capacity)?;
        }
        for i in 0..3 {
            let voter = p.reviewers.get(i).unwrap();
            if voter == p.sponsor || voter == e.current_contract_address() {
                return Err(Denied::Policy);
            }
            for j in 0..i {
                if Some(voter.clone()) == p.reviewers.get(j) { return Err(Denied::Policy); }
            }
            // The escrow cannot verify off-chain conflicts, but a reviewer
            // account cannot also receive a grant in this round.
            for j in 0..n {
                if Some(voter.clone()) == p.recipients.get(j) { return Err(Denied::Policy); }
            }
        }
        let weights = &positions[..n as usize];
        let extra = math::rejected_bonus(weights, p.dispute as usize, p.recipient_cap)
            .ok_or(Denied::Capacity)?;
        let mut onchain_bonus = Vec::new(&e);
        for value in &extra[..n as usize] { onchain_bonus.push_back(*value); }

        let s = State { funded: false, decision: Decision::Pending, approvals: 0,
            rejections: 0, base_paid: 0, tranche_paid: 0, total_paid: 0,
            total_refunded: 0, tranche_expired: false, closed: false };
        e.storage().instance().set(&Key::Policy, &p);
        e.storage().instance().set(&Key::Bonus, &onchain_bonus);
        e.storage().instance().set(&Key::Pool, &amount);
        save(&e, &s);
        e.storage().instance().extend_ttl(extension, extension);
        Ok(())
    }

    // Sponsor's only required post-deployment authorization. No setter exists.
    pub fn fund(e: Env) -> Result<u64, Denied> {
        let p = policy(&e);
        let mut s = state(&e);
        if s.funded || s.closed { return Err(Denied::State); }
        if e.ledger().sequence() > p.decision_end { return Err(Denied::Window); }
        let amount = pool(&e);
        p.sponsor.require_auth();
        s.funded = true;
        save(&e, &s);
        token::TokenClient::new(&e, &p.asset).transfer(
            &p.sponsor, &e.current_contract_address(), &i128::from(amount));
        Ok(amount)
    }

    // The action is readable as a function name in ordinary wallet previews.
    // Neither method accepts a boolean, a destination, an amount, or a list.
    pub fn approve(e: Env, reviewer: Address) -> Result<Decision, Denied> {
        cast_review(&e, reviewer, true)
    }

    pub fn reject(e: Env, reviewer: Address) -> Result<Decision, Denied> {
        cast_review(&e, reviewer, false)
    }

    // Transfer to the immutable payee. Anyone may relay the transfer.
    // Missing trustlines roll this transfer and its paid bit back atomically.
    pub fn claim_base(e: Env, index: u32) -> Result<u64, Denied> {
        let p = policy(&e);
        let mut s = state(&e);
        if !s.funded || s.closed { return Err(Denied::State); }
        if e.ledger().sequence() > p.claim_end { return Err(Denied::Window); }
        if index >= p.recipients.len() || index == p.dispute { return Err(Denied::Claim); }
        let bit = 1u32 << index;
        if s.base_paid & bit != 0 { return Err(Denied::AlreadyClaimed); }
        let amount = p.baseline.get(index).unwrap();
        s.base_paid |= bit;
        s.total_paid = s.total_paid.checked_add(amount).ok_or(Denied::Capacity)?;
        save(&e, &s);
        send(&e, &p, &p.recipients.get(index).unwrap(), amount);
        Ok(amount)
    }

    // Approved means only the disputed row gets its original allocation.
    // Rejected means only the exact precomputed bonuses can be collected.
    pub fn claim_tranche(e: Env, index: u32) -> Result<u64, Denied> {
        let p = policy(&e);
        let mut s = state(&e);
        if !s.funded || s.closed { return Err(Denied::State); }
        if e.ledger().sequence() > p.claim_end { return Err(Denied::Window); }
        if index >= p.recipients.len() { return Err(Denied::Claim); }
        let amount = match s.decision {
            Decision::Approved if index == p.dispute => p.baseline.get(index).unwrap(),
            Decision::Rejected if index != p.dispute => bonus(&e).get(index).unwrap(),
            _ => return Err(Denied::Claim),
        };
        if amount == 0 { return Err(Denied::Claim); }
        let bit = 1u32 << index;
        if s.tranche_paid & bit != 0 { return Err(Denied::AlreadyClaimed); }
        s.tranche_paid |= bit;
        s.total_paid = s.total_paid.checked_add(amount).ok_or(Denied::Capacity)?;
        save(&e, &s);
        send(&e, &p, &p.recipients.get(index).unwrap(), amount);
        Ok(amount)
    }

    // Decision-timeout path returns just the unresolved tranche to the
    // locked sponsor destination. Cleared claims continue through claim_end.
    pub fn expire_dispute(e: Env) -> Result<u64, Denied> {
        let p = policy(&e);
        let mut s = state(&e);
        if !s.funded || s.closed || s.decision != Decision::Pending {
            return Err(Denied::State);
        }
        if e.ledger().sequence() <= p.decision_end { return Err(Denied::Window); }
        let amount = p.baseline.get(p.dispute).unwrap();
        s.decision = Decision::Expired;
        s.tranche_expired = true;
        s.total_refunded = amount;
        save(&e, &s);
        send(&e, &p, &p.sponsor, amount);
        Ok(amount)
    }

    // Fixed destination and bounded amount. Sends no unrelated deposits.
    pub fn close(e: Env) -> Result<u64, Denied> {
        let p = policy(&e);
        let mut s = state(&e);
        if !s.funded || s.closed { return Err(Denied::State); }
        if e.ledger().sequence() <= p.claim_end { return Err(Denied::Window); }
        let amount = pool(&e).checked_sub(s.total_paid).ok_or(Denied::Capacity)?
            .checked_sub(s.total_refunded).ok_or(Denied::Capacity)?;
        if s.decision == Decision::Pending {
            s.decision = Decision::Expired;
            s.tranche_expired = true;
        }
        s.closed = true;
        s.total_refunded = s.total_refunded.checked_add(amount).ok_or(Denied::Capacity)?;
        save(&e, &s);
        send(&e, &p, &p.sponsor, amount);
        Ok(amount)
    }

    pub fn inspect(e: Env) -> (Policy, State, Vec<u64>, u64) {
        (policy(&e), state(&e), bonus(&e), pool(&e))
    }
}
