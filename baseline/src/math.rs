// Fixed transfer units, no floating point, ties by immutable row index.
pub const MAX_ROWS: usize = 16;

pub fn rejected_bonus(
    base: &[u64],
    dispute: usize,
    cap: u64,
) -> Option<[u64; MAX_ROWS]> {
    let n = base.len();
    if !(2..=MAX_ROWS).contains(&n) || dispute >= n || cap == 0 ||
        base.iter().any(|&i| i == 0 || i > cap) ||
        base.iter().map(|&i| u128::from(i)).sum::<u128>() > u128::from(u64::MAX) {
        return None;
    }
    let tranche = base[dispute];
    let mut remaining = tranche;
    let mut active: u32 = ((1u32 << n) - 1) & !(1u32 << dispute);
    let mut out = [0; MAX_ROWS];
    let capacity: u128 = (0..n).filter(|&i| i != dispute)
        .map(|i| u128::from(cap - base[i])).sum();
    if capacity < u128::from(tranche) {
        return None;
    }
    while remaining != 0 && active != 0 {
        let weights: u128 = (0..n).filter(|&i| (active & (1 << i)) != 0)
            .map(|i| u128::from(base[i])).sum();
        let mut capped = 0u32;
        for i in 0..n {
            let bit = 1u32 << i;
            if active & bit != 0 && u128::from(remaining) * u128::from(base[i])
                >= u128::from(cap - base[i]) * weights {
                capped |= bit;
            }
        }
        if capped != 0 {
            for i in 0..n {
                if capped & (1u32 << i) != 0 {
                    out[i] = cap - base[i];
                    remaining = remaining.checked_sub(out[i])?;
                }
            }
            active &= !capped;
            continue;
        }
        let mut fractions = [0u128; MAX_ROWS];
        let mut unassigned = remaining;
        for i in 0..n {
            if active & (1u32 << i) != 0 {
                let scaled = u128::from(remaining) * u128::from(base[i]);
                out[i] = (scaled / weights) as u64;
                fractions[i] = (scaled % weights) + 1;
                unassigned = unassigned.checked_sub(out[i])?;
            }
        }
        while unassigned > 0 {
            let best = (0..n).max_by_key(|&i| (fractions[i], n - i))?;
            if fractions[best] == 0 { return None; }
            out[best] += 1;
            fractions[best] = 0;
            unassigned -= 1;
        }
        remaining = 0;
    }
    if remaining != 0 { return None; }
    Some(out)
}
