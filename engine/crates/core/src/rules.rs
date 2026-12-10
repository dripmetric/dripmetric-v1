//! Every rule the journey uses, named once with where it comes from (CLAUDE.md
//! rule 11). The store passes the time windows to SQL from here, so the database
//! side cannot drift from the core.

/// How far back the journey looks: people first seen, and customers billed, in the
/// last 90 days. The money audit's longest window (M16, `AUDIT_LOOKBACK_DAYS`).
pub const WINDOW_DAYS: i64 = 90;

/// "Went quiet": 7 days without doing anything (the went-quiet leak, brief §8.2).
/// A visit after a gap this long is a person coming back.
pub const QUIET_DAYS: i64 = 7;

/// An incremental run re-reads billing events received this long before the last
/// watermark. A transaction that started before the watermark can commit after it;
/// refolding is idempotent, so reading a little twice costs nothing.
pub const WATERMARK_OVERLAP_SECONDS: i64 = 15 * 60;

/// Health compares the last 30 days of arrivals at a step with the 60 days before.
pub const RECENT_DAYS: i64 = 30;

/// A paying customer with no activity for 14 days is "paying, gone quiet": the
/// payer-going-quiet leak's own horizon (brief §8.2, two weeks running).
pub const PAYER_QUIET_DAYS: i64 = 14;

/// A branch is bad only when its share is both clearly lower (two-proportion test at
/// 95%, |z| ≥ 1.96) and lower by at least 5 points. A smaller gap is not worth a
/// founder's morning even when it is real.
pub const Z_CRITICAL: f64 = 1.96;
pub const BAD_GAP: f64 = 0.05;
/// Severity, the "range" of bad: 5–10 points is 1, 10–20 is 2, 20 or more is 3.
pub const SEVERITY_GAPS: [f64; 2] = [0.10, 0.20];

/// After paying, a bad outcome's severity is by the share of payers it holds:
/// under 5% is 1, 5–15% is 2, 15% or more is 3.
pub const OUTCOME_SEVERITY_SHARES: [f64; 2] = [0.05, 0.15];

/// The sources drawn by name; the rest are grouped as "Other sources".
pub const SOURCES_SHOWN: usize = 6;

/// An estimate of what stuck or departed people were worth needs at least this many
/// payers among the people who reached the same step, or it is not shown.
pub const MIN_PAYERS_FOR_ESTIMATE: usize = 5;

/// Moments (M22): a cancellation, refund or dispute is news for this many days, then
/// it is history the map still shows.
pub const NEWS_DAYS: i64 = 7;
