//! The funnel per step: who reached it, who finished it, who is stuck on it now, and
//! the thresholds every later judgement uses (brief §8.1).
//!
//! This is the TypeScript engine's `funnelFactsFor` + `funnelReport` step counts,
//! rule for rule (`packages/engine/src/funnel/{timing,thresholds,classify}.ts`). The
//! parity test in `packages/ingest/src/__tests__/journey-engine.test.ts` runs both on
//! the same simulated product and requires the same numbers.

use crate::facts::{Facts, FrozenThreshold, Importance, Step, StepState};
use crate::stats::{Distribution, distribution, percentile, sort};
use crate::time::{Micros, SECONDS_PER_HOUR, seconds_between};
use serde::Serialize;
use std::collections::BTreeMap;

/// Brief §8.1: the stuck elapsed threshold is "clamped between 1 and 72 hours".
pub const STUCK_MIN_SECONDS: f64 = 1.0 * 3600.0;
pub const STUCK_MAX_SECONDS: f64 = 72.0 * 3600.0;
/// Settled decision 8: 24 hours when a step has no history of its own yet.
#[allow(clippy::cast_precision_loss)]
pub const STALL_DEFAULT_SECONDS: f64 = (24 * SECONDS_PER_HOUR) as f64;

/// One person on one step, as of `now` (`StepTiming` in timing.ts).
#[derive(Debug, Clone, PartialEq)]
pub struct Timing {
    pub user_key: i32,
    pub step_id: i32,
    pub entered_at: Option<Micros>,
    pub completed_at: Option<Micros>,
    pub elapsed_seconds: Option<f64>,
    pub active_seconds: i64,
    pub gap_seconds: Option<f64>,
    pub idle_seconds: Option<f64>,
    pub reached: bool,
}

impl Timing {
    #[must_use]
    pub const fn completed(&self) -> bool {
        self.completed_at.is_some()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepThresholds {
    pub step_id: i32,
    pub completions: usize,
    pub rushed_seconds: Option<f64>,
    pub stuck_active_seconds: Option<f64>,
    /// Never absent: the override, else p90 clamped to 1–72 hours, else 24 hours.
    pub stuck_elapsed_seconds: f64,
    pub cooling_gap_seconds: Option<f64>,
    pub frozen: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FunnelStep {
    pub step_id: i32,
    pub position: i32,
    pub label: String,
    pub entered: usize,
    pub completed: usize,
    pub dropped_off: usize,
    /// As of `now`: key steps only, by the brief's own wording.
    pub stuck_now: usize,
    pub elapsed: Distribution,
    pub thresholds: StepThresholds,
}

/// One person's timings across every step, in position order (`timingsForUser`).
#[must_use]
pub fn timings_for_person(states: &[&StepState], ordered: &[&Step], now: Micros) -> Vec<Timing> {
    let by_step: BTreeMap<i32, &StepState> = states.iter().map(|s| (s.step_id, *s)).collect();
    let user_key = states.first().map_or(-1, |s| s.user_key);

    ordered
        .iter()
        .enumerate()
        .map(|(index, step)| {
            let fact = by_step.get(&step.id);
            let entered_at = fact.and_then(|f| f.entered_at);
            let completed_at = fact.and_then(|f| f.completed_at);

            // The gap runs to the next step the person actually entered, however far on.
            let gap_seconds = completed_at.and_then(|done| {
                ordered[index + 1..]
                    .iter()
                    .find_map(|next| by_step.get(&next.id).and_then(|f| f.entered_at))
                    .map(|next_entered| seconds_between(done, next_entered).max(0.0))
            });

            let last_event_at = fact.and_then(|f| f.last_event_at).or(entered_at);
            Timing {
                user_key,
                step_id: step.id,
                entered_at,
                completed_at,
                elapsed_seconds: match (entered_at, completed_at) {
                    (Some(from), Some(to)) => Some(seconds_between(from, to).max(0.0)),
                    _ => None,
                },
                active_seconds: fact.map_or(0, |f| f.active_seconds),
                gap_seconds,
                idle_seconds: match (completed_at, last_event_at) {
                    (None, Some(last)) => Some(seconds_between(last, now).max(0.0)),
                    _ => None,
                },
                reached: entered_at.is_some() || completed_at.is_some(),
            }
        })
        .collect()
}

/// A step's thresholds from its own people's history (`thresholdsFor`).
#[must_use]
pub fn thresholds_for(step: &Step, timings: &[&Timing]) -> StepThresholds {
    let mut elapsed: Vec<f64> = timings.iter().filter_map(|t| t.elapsed_seconds).collect();
    #[allow(clippy::cast_precision_loss)]
    let mut active: Vec<f64> = timings
        .iter()
        .filter(|t| t.completed() && t.active_seconds > 0)
        .map(|t| t.active_seconds as f64)
        .collect();
    let mut gaps: Vec<f64> = timings.iter().filter_map(|t| t.gap_seconds).collect();
    sort(&mut elapsed);
    sort(&mut active);
    sort(&mut gaps);

    let p90 = percentile(&elapsed, 0.9);
    #[allow(clippy::cast_precision_loss)]
    let stuck_elapsed_seconds = match (step.stall_override_seconds, p90) {
        (Some(seconds), _) => seconds as f64,
        (None, None) => STALL_DEFAULT_SECONDS,
        (None, Some(p90)) => p90.clamp(STUCK_MIN_SECONDS, STUCK_MAX_SECONDS),
    };

    StepThresholds {
        step_id: step.id,
        completions: elapsed.len(),
        rushed_seconds: percentile(&elapsed, 0.1),
        stuck_active_seconds: percentile(&active, 0.9),
        stuck_elapsed_seconds,
        cooling_gap_seconds: percentile(&gaps, 0.9),
        frozen: false,
    }
}

fn frozen_into(frozen: &FrozenThreshold) -> StepThresholds {
    StepThresholds {
        step_id: frozen.step_id,
        completions: frozen.completions,
        rushed_seconds: frozen.rushed_seconds,
        stuck_active_seconds: frozen.stuck_active_seconds,
        stuck_elapsed_seconds: frozen.stuck_elapsed_seconds,
        cooling_gap_seconds: frozen.cooling_gap_seconds,
        frozen: true,
    }
}

/// Stuck (brief §8.1, `isStuck`): on a key step, unfinished, and either active past
/// the step's p90 or with no progress past its elapsed bar.
#[must_use]
pub fn is_stuck(step: &Step, timing: &Timing, thresholds: &StepThresholds) -> bool {
    if step.importance != Importance::Key || timing.completed() || timing.entered_at.is_none() {
        return false;
    }
    #[allow(clippy::cast_precision_loss)]
    let active_past = thresholds
        .stuck_active_seconds
        .is_some_and(|bar| timing.active_seconds as f64 > bar);
    let no_progress = timing
        .idle_seconds
        .is_some_and(|idle| idle > thresholds.stuck_elapsed_seconds);
    active_past || no_progress
}

/// Steps in position order, borrowed.
#[must_use]
pub fn ordered_steps(steps: &[Step]) -> Vec<&Step> {
    let mut ordered: Vec<&Step> = steps.iter().collect();
    ordered.sort_by_key(|s| s.position);
    ordered
}

/// Every person's timings, grouped by step, for the people who reached it.
#[must_use]
pub fn timings_by_step(facts: &Facts, now: Micros) -> BTreeMap<i32, Vec<Timing>> {
    let ordered = ordered_steps(&facts.steps);
    let mut by_person: BTreeMap<i32, Vec<&StepState>> = BTreeMap::new();
    for state in &facts.states {
        by_person.entry(state.user_key).or_default().push(state);
    }
    let mut by_step: BTreeMap<i32, Vec<Timing>> = BTreeMap::new();
    for states in by_person.values() {
        for timing in timings_for_person(states, &ordered, now) {
            if timing.reached {
                by_step.entry(timing.step_id).or_default().push(timing);
            }
        }
    }
    by_step
}

/// The thresholds in force per step: computed, unless a marked change froze them.
#[must_use]
pub fn thresholds(
    facts: &Facts,
    by_step: &BTreeMap<i32, Vec<Timing>>,
) -> BTreeMap<i32, StepThresholds> {
    let frozen: BTreeMap<i32, &FrozenThreshold> =
        facts.frozen.iter().map(|f| (f.step_id, f)).collect();
    facts
        .steps
        .iter()
        .map(|step| {
            let computed = frozen.get(&step.id).map_or_else(
                || {
                    let timings: Vec<&Timing> = by_step
                        .get(&step.id)
                        .map(|t| t.iter().collect())
                        .unwrap_or_default();
                    thresholds_for(step, &timings)
                },
                |f| frozen_into(f),
            );
            (step.id, computed)
        })
        .collect()
}

/// The funnel, step by step, as of `now`.
#[must_use]
pub fn funnel(facts: &Facts, now: Micros) -> Vec<FunnelStep> {
    let by_step = timings_by_step(facts, now);
    let in_force = thresholds(facts, &by_step);
    let empty = Vec::new();

    ordered_steps(&facts.steps)
        .into_iter()
        .map(|step| {
            let timings = by_step.get(&step.id).unwrap_or(&empty);
            let thresholds = in_force[&step.id].clone();
            let entered = timings.len();
            let completed = timings.iter().filter(|t| t.completed()).count();
            let stuck_now = timings
                .iter()
                .filter(|t| is_stuck(step, t, &thresholds))
                .count();
            let elapsed: Vec<f64> = timings.iter().filter_map(|t| t.elapsed_seconds).collect();
            FunnelStep {
                step_id: step.id,
                position: step.position,
                label: step.label.clone(),
                entered,
                completed,
                dropped_off: entered - completed,
                stuck_now,
                elapsed: if entered == 0 {
                    Distribution::empty()
                } else {
                    distribution(&elapsed)
                },
                thresholds,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::days;

    const H: i64 = 3_600_000_000;

    fn step(id: i32, position: i32, importance: Importance) -> Step {
        Step {
            id,
            position,
            label: format!("Step {id}"),
            importance,
            expected_seconds: None,
            stall_override_seconds: None,
        }
    }

    fn state(
        user_key: i32,
        step_id: i32,
        entered: Option<i64>,
        completed: Option<i64>,
    ) -> StepState {
        StepState {
            user_key,
            step_id,
            entered_at: entered,
            completed_at: completed,
            active_seconds: 0,
            last_event_at: completed.or(entered),
        }
    }

    #[test]
    fn counts_reached_completed_and_stuck() {
        let now = days(30);
        let facts = Facts {
            steps: vec![step(1, 1, Importance::Key), step(2, 2, Importance::Key)],
            states: vec![
                state(10, 1, Some(0), Some(H)),
                state(10, 2, Some(2 * H), None), // idle for days on a key step: stuck
                state(11, 1, Some(days(30) - H / 2), None), // half an hour idle: not yet
                state(12, 1, None, Some(H)),     // reached by its completion alone
            ],
            ..Facts::default()
        };
        let report = funnel(&facts, now);
        assert_eq!(report[0].entered, 3);
        assert_eq!(report[0].completed, 2);
        assert_eq!(report[0].stuck_now, 0);
        assert_eq!(report[1].entered, 1);
        assert_eq!(report[1].stuck_now, 1);
        // No completions with a known entry beyond one: the 1-hour clamp applies.
        assert!((report[0].thresholds.stuck_elapsed_seconds - STUCK_MIN_SECONDS).abs() < 1e-9);
        assert!((report[1].thresholds.stuck_elapsed_seconds - STALL_DEFAULT_SECONDS).abs() < 1e-9);
    }

    #[test]
    fn a_frozen_threshold_wins() {
        let facts = Facts {
            steps: vec![step(1, 1, Importance::Key)],
            frozen: vec![FrozenThreshold {
                step_id: 1,
                completions: 40,
                rushed_seconds: None,
                stuck_active_seconds: None,
                stuck_elapsed_seconds: 7200.0,
                cooling_gap_seconds: None,
            }],
            ..Facts::default()
        };
        let report = funnel(&facts, 0);
        assert!(report[0].thresholds.frozen);
        assert!((report[0].thresholds.stuck_elapsed_seconds - 7200.0).abs() < 1e-9);
    }

    #[test]
    fn optional_steps_are_never_stuck() {
        let facts = Facts {
            steps: vec![step(1, 1, Importance::Optional)],
            states: vec![state(10, 1, Some(0), None)],
            ..Facts::default()
        };
        assert_eq!(funnel(&facts, days(10))[0].stuck_now, 0);
    }
}
