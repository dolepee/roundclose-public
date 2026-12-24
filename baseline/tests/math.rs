#[path = "../src/math.rs"]
mod math;
use math::rejected_bonus;

const BASE: [u64; 16] = [500000,500000,500000,498793,454800,449183,428566,406386,246461,185016,164525,149264,141469,131288,128684,115565];

#[test]
fn historical_round_keeps_every_cleared_award_fixed() {
    assert_eq!(BASE.iter().sum::<u64>(), 5_000_000);
    let dispute = 12;
    let out = rejected_bonus(&BASE, dispute, 500_000).unwrap();
    assert_eq!(5_000_000 - BASE[dispute], 4_858_531);
    assert_eq!(BASE[dispute], 141_469);
    assert_eq!(out.iter().sum::<u64>(), 141_469);
    assert_eq!(out[dispute], 0);
    assert!(BASE.iter().zip(out).all(|(&base, extra)| base + extra <= 500_000));
}

#[test]
fn both_outcomes_for_each_possible_single_dispute_conserve_the_pool() {
    for i in 0..16 {
        let baseline_paid = BASE.iter().sum::<u64>() - BASE[i];
        let approved = baseline_paid + BASE[i];
        let extra = rejected_bonus(&BASE, i, 500_000).unwrap();
        let rejected = baseline_paid + extra.iter().sum::<u64>();
        assert_eq!((approved, rejected), (5_000_000, 5_000_000));
        assert_eq!(extra[i], 0);
        assert!(BASE.iter().zip(extra).all(|(&base, x)| base + x <= 500_000));
    }
}

#[test]
fn real_token_units_and_stable_ties() {
    let scaled = BASE.map(|x| x * 100_000); // 7 decimal stablecoin issued units.
    let out = rejected_bonus(&scaled, 12, 50_000_000_000).unwrap();
    assert_eq!(out.iter().sum::<u64>(), 14_146_900_000);
    let ties = rejected_bonus(&[1,1,1], 2, 3).unwrap();
    assert_eq!(&ties[..3], &[1,0,0]);
}

#[test]
fn reject_unsafe_configuration_and_verify_capacity_corner() {
    assert!(rejected_bonus(&[10,10,1], 2, 10).is_none());
    assert!(rejected_bonus(&[0,3,2], 2, 10).is_none());
    assert!(rejected_bonus(&[11,3,2], 2, 10).is_none());
    assert!(rejected_bonus(&[1,3,2], 3, 10).is_none());
    assert_eq!(&rejected_bonus(&[9,8,3], 2, 10).unwrap()[..3], &[1,2,0]);
}
