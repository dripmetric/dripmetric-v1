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
