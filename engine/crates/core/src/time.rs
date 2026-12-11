//! Time as plain numbers. The core is given `now`; it never asks for it.

/// Microseconds since 1970-01-01T00:00:00Z. Postgres' own precision.
pub type Micros = i64;

pub const MICROS_PER_SECOND: i64 = 1_000_000;
pub const SECONDS_PER_HOUR: i64 = 60 * 60;
pub const SECONDS_PER_DAY: i64 = 24 * SECONDS_PER_HOUR;

/// Seconds from `from` to `to`, as the TypeScript engine computes them
/// (`(to - from) / 1000` over milliseconds): fractional, and negative when `to` is
/// earlier.
#[must_use]
pub fn seconds_between(from: Micros, to: Micros) -> f64 {
    // Exact for any instant this product will see: the difference is far below 2^53.
    #[allow(clippy::cast_precision_loss)]
    let micros = (to - from) as f64;
    micros / 1_000_000.0
}

/// `days` days, in microseconds.
#[must_use]
pub const fn days(days: i64) -> Micros {
    days * SECONDS_PER_DAY * MICROS_PER_SECOND
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seconds_are_fractional_and_signed() {
        assert!((seconds_between(0, 1_500_000) - 1.5).abs() < f64::EPSILON);
        assert!((seconds_between(1_500_000, 0) + 1.5).abs() < f64::EPSILON);
        assert_eq!(days(1), 86_400_000_000);
    }
}
