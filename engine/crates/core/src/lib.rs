//! The journey engine's pure core (M20).
//!
//! Facts and `now` go in; numbers come out. Nothing here reads a clock, a file, the
//! network or the database (CLAUDE.md rule 9, enforced for this crate by
//! `clippy.toml`), so every result can be reproduced from the facts it was given
//! (CLAUDE.md rule 10).
//!
//! Time is counted in microseconds since the Unix epoch, the precision Postgres
//! stores. The store converts at the edge; the core never sees a date type.

pub mod billing;
pub mod digest;
pub mod facts;
pub mod funnel;
pub mod journey;
pub mod moments;
pub mod rules;
pub mod stats;
pub mod time;

pub use billing::{BillingEvent, BillingFold, BillingKind, fold};
pub use facts::{Facts, FrozenThreshold, Importance, Step, StepState};
pub use funnel::{FunnelStep, StepThresholds, funnel};
pub use journey::{Journey, journey};
pub use moments::{Moment, TrackingQuiet, moments};
pub use time::Micros;

/// The version written beside every result, so a stored number can say which engine
/// produced it.
pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
