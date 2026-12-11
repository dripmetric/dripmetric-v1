//! The arithmetic behind every number: percentiles, distributions, shares and a
//! two-proportion test. The same definitions as `packages/engine/src/funnel/stats.ts`,
//! so the two engines cannot disagree about a median.

use serde::Serialize;

/// Brief §8.1: percentiles are shown "once 20 users have completed the step".
/// Also the smallest group the journey judges good or bad; below it, "too few to tell".
pub const MIN_PEOPLE: usize = 20;

/// One percentile of an already-sorted list, by linear interpolation: Postgres'
/// `percentile_cont`, and the TypeScript engine's `percentile`.
#[must_use]
pub fn percentile(sorted: &[f64], fraction: f64) -> Option<f64> {
    match sorted.len() {
        0 => None,
        1 => Some(sorted[0]),
        len => {
            #[allow(clippy::cast_precision_loss)]
            let position = fraction * (len - 1) as f64;
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let lower = position.floor() as usize;
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let upper = position.ceil() as usize;
            if lower == upper {
                return Some(sorted[lower]);
            }
            #[allow(clippy::cast_precision_loss)]
            let weight = position - lower as f64;
            Some(sorted[lower] + weight * (sorted[upper] - sorted[lower]))
        }
    }
}

/// Sorts in place, the way JavaScript's `(a, b) => a - b` does for finite numbers.
pub fn sort(values: &mut [f64]) {
    values.sort_by(f64::total_cmp);
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Distribution {
    pub count: usize,
    pub average: Option<f64>,
    pub p10: Option<f64>,
    pub p25: Option<f64>,
    pub median: Option<f64>,
    pub p75: Option<f64>,
    pub p90: Option<f64>,
    /// True once `count` reaches `MIN_PEOPLE`; the percentiles are absent before.
    pub enough: bool,
}

impl Distribution {
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            count: 0,
            average: None,
            p10: None,
            p25: None,
            median: None,
            p75: None,
            p90: None,
            enough: false,
        }
    }
}

#[must_use]
pub fn distribution(values: &[f64]) -> Distribution {
    if values.is_empty() {
        return Distribution::empty();
    }
    let mut sorted = values.to_vec();
    sort(&mut sorted);
    #[allow(clippy::cast_precision_loss)]
    let average = sorted.iter().sum::<f64>() / sorted.len() as f64;
    let enough = sorted.len() >= MIN_PEOPLE;
    let at = |fraction| {
        if enough {
            percentile(&sorted, fraction)
        } else {
            None
        }
    };
    Distribution {
        count: sorted.len(),
        average: Some(average),
        p10: at(0.1),
        p25: at(0.25),
        median: at(0.5),
        p75: at(0.75),
        p90: at(0.9),
        enough,
    }
}

/// A share, with "nobody" as `None` rather than zero.
#[must_use]
pub fn rate(part: usize, whole: usize) -> Option<f64> {
    if whole == 0 {
        return None;
    }
    #[allow(clippy::cast_precision_loss)]
    Some(part as f64 / whole as f64)
}

/// The two-proportion z statistic for `a` against `b` (pooled). Negative when `a`
/// is the lower share. `None` when either group is empty or the pooled share is 0 or 1.
#[must_use]
pub fn two_proportion_z(
    a_hits: usize,
    a_total: usize,
    b_hits: usize,
    b_total: usize,
) -> Option<f64> {
    if a_total == 0 || b_total == 0 {
        return None;
    }
    #[allow(clippy::cast_precision_loss)]
    let (ah, at, bh, bt) = (a_hits as f64, a_total as f64, b_hits as f64, b_total as f64);
    let pooled = (ah + bh) / (at + bt);
    let variance = pooled * (1.0 - pooled) * (1.0 / at + 1.0 / bt);
    if variance <= 0.0 {
        return None;
    }
    Some((ah / at - bh / bt) / variance.sqrt())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentile_matches_percentile_cont() {
        // SELECT percentile_cont(0.9) WITHIN GROUP (ORDER BY x) FROM unnest('{1,2,3,4}') = 3.7
        let sorted = [1.0, 2.0, 3.0, 4.0];
        assert!((percentile(&sorted, 0.9).unwrap() - 3.7).abs() < 1e-12);
        assert!((percentile(&sorted, 0.5).unwrap() - 2.5).abs() < 1e-12);
        assert_eq!(percentile(&[7.0], 0.9), Some(7.0));
        assert_eq!(percentile(&[], 0.5), None);
    }

    #[test]
    fn percentiles_are_withheld_below_twenty() {
        let few: Vec<f64> = (0..19).map(f64::from).collect();
        let d = distribution(&few);
        assert_eq!(d.count, 19);
        assert!(d.median.is_none() && !d.enough && d.average.is_some());
        let many: Vec<f64> = (0..20).map(f64::from).collect();
        assert!(distribution(&many).median.is_some());
    }

    #[test]
    fn two_proportions() {
        // 30/100 against 50/100: clearly lower.
        let z = two_proportion_z(30, 100, 50, 100).unwrap();
        assert!(z < -2.8 && z > -3.0, "{z}");
        assert!(two_proportion_z(0, 0, 1, 2).is_none());
        assert!(two_proportion_z(0, 10, 0, 10).is_none());
    }
}
