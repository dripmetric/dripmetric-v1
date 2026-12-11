//! What the engine is given. Every field is a fact read from a table; nothing here is
//! a judgement. The store fills these; the tests build them by hand.

use crate::billing::BillingFold;
use crate::time::Micros;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Importance {
    Key,
    Normal,
    Optional,
}

/// One step of the active funnel, in the founder's own words (`funnel_steps`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub id: i32,
    pub position: i32,
    pub label: String,
    pub importance: Importance,
    pub expected_seconds: Option<i64>,
    /// Overrides the stall default for this step (settled decision 8).
    pub stall_override_seconds: Option<i64>,
}

/// One row of `user_step_state`: earliest entered, earliest completed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepState {
    pub user_key: i32,
    pub step_id: i32,
    pub entered_at: Option<Micros>,
    pub completed_at: Option<Micros>,
    pub active_seconds: i64,
    pub last_event_at: Option<Micros>,
}

/// Thresholds a marked change froze (`step_thresholds.frozen_by_change_id`). A frozen
/// set wins outright, so a before-and-after is measured against a fixed bar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenThreshold {
    pub step_id: i32,
    pub completions: usize,
    pub rushed_seconds: Option<f64>,
    pub stuck_active_seconds: Option<f64>,
    pub stuck_elapsed_seconds: f64,
    pub cooling_gap_seconds: Option<f64>,
}

/// Where a person or visitor came from: the first visit we saw.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// The channel by the funnel's own rule (`loadSegmentFacts`): `paid: <network>`,
    /// then the campaign source, then the referring domain. `None` when the visit
    /// carried nothing: typed in, a bookmark, an app, or a referrer that was hidden.
    pub channel: Option<String>,
}

/// One person the founder's product knows (`end_users`, not internal, not deleted).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub user_key: i32,
    pub first_seen_at: Micros,
    pub signed_up_at: Option<Micros>,
    pub activated_at: Option<Micros>,
    pub paid_at: Option<Micros>,
    /// Their last event of any kind.
    pub last_seen_at: Option<Micros>,
    pub source: Source,
    /// The start of the latest visit that followed 7 or more quiet days, if any.
    pub came_back_at: Option<Micros>,
}

/// Visitors who never became a person, counted per source over the window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisitorCount {
    pub source: Source,
    pub visitors: usize,
}

/// Everything one run needs, for one project.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub steps: Vec<Step>,
    pub states: Vec<StepState>,
    pub frozen: Vec<FrozenThreshold>,
    pub people: Vec<Person>,
    pub visitors: Vec<VisitorCount>,
    /// One fold per person with any billing event (`journey_billing`).
    pub billing: Vec<BillingFold>,
}
