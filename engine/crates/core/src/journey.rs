//! The journey (M21): every person placed on one left-to-right map of the product.
//!
//! ```text
//!  sources ──┐
//!  sources ──┼── step 1 ── step 2 ── … ── step n ── Paid ──┬── renewed, upgraded, first period
//!  sources ──┘     │  │       │  │           │  │          ├── paying but quiet, cancelling
//!                stuck left  stuck left    stuck left      └── card failed, cancelled, refunded
//! ```
//!
//! The spine is the founder's own funnel, in order, then "Paid". Each person is AT
//! exactly one place: the first spine node they have not got past, or an outcome
//! after paying. At a spine node they are moving (active within the step's usual
//! time), stuck (quiet longer than 9 in 10 people who got through took) or gone
//! (quiet for 7 days).
//!
//! Every branch is judged against the product's own history: a step's share getting
//! through in the last 30 days against the 60 days before, or, with too little
//! history, against the product's other steps. Bad has a range (severity 1–3) and
//! "too few to tell" is its own answer, never a colour pretending to know.

use crate::billing::BillingFold;
use crate::facts::{Facts, Importance, Person, Step};
use crate::funnel::{
    STALL_DEFAULT_SECONDS, STUCK_MAX_SECONDS, STUCK_MIN_SECONDS, thresholds, timings_by_step,
};
use crate::rules::{
    BAD_GAP, MIN_PAYERS_FOR_ESTIMATE, OUTCOME_SEVERITY_SHARES, PAYER_QUIET_DAYS, QUIET_DAYS,
    RECENT_DAYS, SEVERITY_GAPS, SOURCES_SHOWN, WINDOW_DAYS, Z_CRITICAL,
};
use crate::stats::{MIN_PEOPLE, percentile, rate, sort, two_proportion_z};
use crate::time::{Micros, days, seconds_between};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NodeKind {
    Source,
    Step,
    Paid,
    Outcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Health {
    Good,
    Bad,
    /// Too few people to tell. Shown grey, with how many more are needed.
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Judgement {
    pub health: Health,
    /// 0 unless bad; 1–3 when bad.
    pub severity: u8,
    /// One plain sentence a founder can read, with the numbers in it.
    pub reason: String,
    /// The share this branch has, and what it was compared with.
    pub rate: Option<f64>,
    pub benchmark: Option<f64>,
}

impl Judgement {
    fn unknown(reason: String) -> Self {
        Self {
            health: Health::Unknown,
            severity: 0,
            reason,
            rate: None,
            benchmark: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Basis {
    /// Amounts from billing events, added up.
    Real,
    /// People × the share who paid among those who got as far × a typical first payment.
    Estimate,
}

/// Money in minor units of one currency, with how it was computed (CLAUDE.md rule 7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Money {
    pub currency: String,
    pub minor: i64,
    pub basis: Basis,
    /// How many people it adds up.
    pub people: usize,
    /// For an estimate: the share who paid, in basis points (1/100 of a percent).
    pub share_bp: Option<u32>,
    /// For an estimate: the typical first payment it multiplies by.
    pub each: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    /// Got here at all.
    pub reached: usize,
    /// Got past here.
    pub through: usize,
    pub moving: usize,
    pub stuck: usize,
    pub left: usize,
    /// Went quiet for 7 days or more at some point and then came back.
    pub came_back: usize,
    /// Sources only: visitors who never became a person.
    pub visitors: usize,
    /// Sources only: of the people, how many paid.
    pub paid: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub key: String,
    pub kind: NodeKind,
    pub label: String,
    pub column: i32,
    pub row: i32,
    pub step_id: Option<i32>,
    pub optional: bool,
    pub people: usize,
    pub counts: Counts,
    pub judgement: Judgement,
    pub money: Vec<Money>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EdgeKind {
    Source,
    Next,
    Stuck,
    Left,
    Outcome,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub kind: EdgeKind,
    pub people: usize,
    pub judgement: Judgement,
    pub money: Vec<Money>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    Moving,
    Stuck,
    Left,
    FirstPeriod,
    Renewed,
    Upgraded,
    QuietPayer,
    Cancelling,
    CardFailed,
    Cancelled,
    Refunded,
}

impl State {
    /// Outcomes after paying, in the order they are drawn, top to bottom.
    pub const AFTER_PAYING: [Self; 8] = [
        Self::FirstPeriod,
        Self::Renewed,
        Self::Upgraded,
        Self::QuietPayer,
        Self::Cancelling,
        Self::CardFailed,
        Self::Cancelled,
        Self::Refunded,
    ];

    #[must_use]
    pub const fn key(self) -> &'static str {
        match self {
            Self::Moving => "moving",
            Self::Stuck => "stuck",
            Self::Left => "left",
            Self::FirstPeriod => "first-period",
            Self::Renewed => "renewed",
            Self::Upgraded => "upgraded",
            Self::QuietPayer => "quiet-payer",
            Self::Cancelling => "cancelling",
            Self::CardFailed => "card-failed",
            Self::Cancelled => "cancelled",
            Self::Refunded => "refunded",
        }
    }

    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Moving => "Moving",
            Self::Stuck => "Stuck",
            Self::Left => "Gone quiet",
            Self::FirstPeriod => "First period",
            Self::Renewed => "Renewed",
            Self::Upgraded => "Upgraded",
            Self::QuietPayer => "Paying, gone quiet",
            Self::Cancelling => "Cancelling",
            Self::CardFailed => "Card failed",
            Self::Cancelled => "Cancelled",
            Self::Refunded => "Refunded",
        }
    }

    /// Outcomes that cost or risk money. The rest are good news.
    #[must_use]
    pub const fn is_bad(self) -> bool {
        matches!(
            self,
            Self::Stuck
                | Self::Left
                | Self::QuietPayer
                | Self::Cancelling
                | Self::CardFailed
                | Self::Cancelled
                | Self::Refunded
        )
    }

    /// Paying now (including the ones at risk of stopping).
    #[must_use]
    pub const fn is_paying(self) -> bool {
        matches!(
            self,
            Self::FirstPeriod
                | Self::Renewed
                | Self::Upgraded
                | Self::QuietPayer
                | Self::Cancelling
        )
    }
}

/// Where one person is, and since when.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub user_key: i32,
    pub node_key: String,
    pub state: State,
    pub since: Micros,
    pub source_key: String,
    /// The furthest step position they completed, if any.
    pub furthest_position: Option<i32>,
    pub came_back_at: Option<Micros>,
    pub last_seen_at: Option<Micros>,
    /// What they pay, failed to pay, or (estimated) were worth.
    pub value: Option<Money>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub window_days: i64,
    pub visitors: usize,
    pub people: usize,
    pub paying: usize,
    pub main_currency: Option<String>,
    /// Per currency: paying now, at risk (failed cards, cancelling, quiet payers), lost.
    pub paying_money: Vec<Money>,
    pub at_risk_money: Vec<Money>,
    pub lost_money: Vec<Money>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Journey {
    pub as_of: Micros,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub people: Vec<Place>,
    pub summary: Summary,
}

pub const PAID_KEY: &str = "paid";
pub const NO_SOURCE_KEY: &str = "source:none";
pub const OTHER_SOURCES_KEY: &str = "source:other";

/// The source a channel is drawn as. `www.` is dropped so one site is one source.
#[must_use]
pub fn source_key(channel: Option<&str>) -> String {
    match channel.map(str::trim).filter(|c| !c.is_empty()) {
        None => NO_SOURCE_KEY.to_owned(),
        Some(c) => format!(
            "source:{}",
            c.strip_prefix("www.").unwrap_or(c).to_lowercase()
        ),
    }
}

fn source_label(key: &str) -> String {
    match key {
        NO_SOURCE_KEY => "No source (typed in, a bookmark, an app, or hidden)".to_owned(),
        OTHER_SOURCES_KEY => "Other sources".to_owned(),
        _ => key.trim_start_matches("source:").to_owned(),
    }
}

/// The spine: every funnel step in order, then "Paid".
struct Spine<'a> {
    steps: Vec<&'a Step>,
    /// Index of each step id in `steps`.
    index: HashMap<i32, usize>,
}

impl Spine<'_> {
    fn paid(&self) -> usize {
        self.steps.len()
    }

    fn key(&self, i: usize) -> String {
        self.steps
            .get(i)
            .map_or_else(|| PAID_KEY.to_owned(), |step| format!("step:{}", step.id))
    }

    fn optional(&self, i: usize) -> bool {
        self.steps
            .get(i)
            .is_some_and(|s| s.importance == Importance::Optional)
    }

    /// The first non-optional node at or after `i` (Paid is never optional).
    fn settle(&self, mut i: usize) -> usize {
        while self.optional(i) {
            i += 1;
        }
        i
    }
}

/// One person's walk along the spine, as facts.
struct Walk {
    /// The spine node they are at; `paid + 1` once they have paid.
    at: usize,
    /// When they arrived at each spine node up to and including `at` (capped at paid).
    arrived: Vec<Micros>,
    furthest_position: Option<i32>,
    idle_seconds: f64,
}

fn walk(
    person: &Person,
    completions: &BTreeMap<usize, Micros>,
    spine: &Spine<'_>,
    paid_at: Option<Micros>,
    now: Micros,
) -> Walk {
    let furthest = completions.keys().next_back().copied();
    // The first node is arrived at on sign-up (or first sight, without a sign-up).
    let start = person.signed_up_at.unwrap_or(person.first_seen_at);
    let at = if paid_at.is_some() {
        spine.paid() + 1
    } else {
        spine.settle(furthest.map_or(0, |f| f + 1))
    };

    // Arrival at node i: the completion of the step before it, or the arrival at the
    // one before that when it was skipped; the first node is arrived at on sign-up.
    let last = at.min(spine.paid());
    let mut arrived = Vec::with_capacity(last + 1);
    let mut current = start;
    for i in 0..=last {
        if i > 0 {
            if let Some(done) = completions.get(&(i - 1)) {
                current = *done;
            }
        }
        if i == spine.paid() {
            if let Some(furthest_done) = furthest.and_then(|f| completions.get(&f)) {
                current = current.max(*furthest_done);
            }
        }
        arrived.push(current);
    }

    let last_seen = person.last_seen_at.unwrap_or(current);
    Walk {
        at,
        arrived,
        furthest_position: furthest
            .and_then(|f| spine.steps.get(f))
            .map(|s| s.position),
        idle_seconds: seconds_between(last_seen, now).max(0.0),
    }
}

/// Where a paying customer stands, from their billing fold and their activity.
fn after_paying(fold: Option<&BillingFold>, paid_at: Micros, idle_seconds: f64) -> (State, Micros) {
    let Some(f) = fold else {
        return (State::FirstPeriod, paid_at);
    };
    let last_paid = f.last_paid_at.unwrap_or(paid_at);
    #[allow(clippy::cast_precision_loss)]
    let quiet = idle_seconds >= (PAYER_QUIET_DAYS * 86_400) as f64;
    if let Some(at) = f
        .refunded_at
        .filter(|at| *at >= last_paid)
        .or(f.disputed_at.filter(|at| *at >= last_paid))
    {
        return (State::Refunded, at);
    }
    if let Some(at) = f.cancelled_at {
        return (State::Cancelled, at);
    }
    if let Some(at) = f.failed_since {
        return (State::CardFailed, at);
    }
    if let Some(at) = f.cancel_scheduled_at {
        return (State::Cancelling, at);
    }
    if quiet {
        return (State::QuietPayer, last_paid);
    }
    if let Some(at) = f.upgraded_at {
        return (State::Upgraded, at);
    }
    if f.renewals > 0 {
        return (State::Renewed, last_paid);
    }
    (State::FirstPeriod, f.first_paid_at.unwrap_or(paid_at))
}

fn severity_for_gap(gap: f64) -> u8 {
    if gap >= SEVERITY_GAPS[1] {
        3
    } else if gap >= SEVERITY_GAPS[0] {
        2
    } else {
        1
    }
}

fn pct(share: f64) -> String {
    format!("{:.0}%", share * 100.0)
}

/// Judges `hits/total` against `base_hits/base_total`. `what` names the share in the
/// founder's words ("get through", "sign up"); `against` names the comparison.
fn compare(
    hits: usize,
    total: usize,
    base_hits: usize,
    base_total: usize,
    what: &str,
    against: &str,
) -> Judgement {
    if total < MIN_PEOPLE {
        return Judgement::unknown(format!(
            "Too few people to tell yet: {total} of the {MIN_PEOPLE} needed."
        ));
    }
    let share = rate(hits, total).unwrap_or(0.0);
    if base_total < MIN_PEOPLE {
        return Judgement {
            health: Health::Unknown,
            severity: 0,
            reason: format!("{} {what}. Nothing to compare it with yet.", pct(share)),
            rate: Some(share),
            benchmark: None,
        };
    }
    let benchmark = rate(base_hits, base_total).unwrap_or(0.0);
    let gap = benchmark - share;
    let z = two_proportion_z(hits, total, base_hits, base_total).unwrap_or(0.0);
    if z <= -Z_CRITICAL && gap >= BAD_GAP {
        Judgement {
            health: Health::Bad,
            severity: severity_for_gap(gap),
            reason: format!(
                "{} {what}, against {} {against}.",
                pct(share),
                pct(benchmark)
            ),
            rate: Some(share),
            benchmark: Some(benchmark),
        }
    } else {
        Judgement {
            health: Health::Good,
            severity: 0,
            reason: format!("{} {what}; {} {against}.", pct(share), pct(benchmark)),
            rate: Some(share),
            benchmark: Some(benchmark),
        }
    }
}

/// Money per currency, added up from (currency, minor) pairs.
fn sum_money(items: impl Iterator<Item = (String, i64)>, basis: Basis) -> Vec<Money> {
    let mut by: BTreeMap<String, (i64, usize)> = BTreeMap::new();
    for (currency, minor) in items {
        let entry = by.entry(currency).or_default();
        entry.0 += minor;
        entry.1 += 1;
    }
    by.into_iter()
        .map(|(currency, (minor, people))| Money {
            currency,
            minor,
            basis,
            people,
            share_bp: None,
            each: None,
        })
        .collect()
}

/// The money one person in this state carries, from their fold.
fn real_value(state: State, fold: Option<&BillingFold>) -> Option<(String, i64)> {
    let f = fold?;
    let currency = f.currency.clone()?;
    let minor = match state {
        State::CardFailed => f.failed_amount.or(f.last_amount)?,
        State::Refunded => Some(f.refunded_amount)
            .filter(|a| *a > 0)
            .or(f.last_amount)?,
        _ => f.last_amount?,
    };
    Some((currency, minor))
}

fn main_currency(folds: &[BillingFold]) -> Option<String> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for fold in folds {
        if let (Some(c), Some(_)) = (fold.currency.as_deref(), fold.first_amount) {
            *counts.entry(c).or_default() += 1;
        }
    }
    // Most common; ties go to the alphabetically first, so the answer is stable.
    counts
        .into_iter()
        .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(a.0)))
        .map(|(c, _)| c.to_owned())
}

/// The stuck bar at Paid: 9 in 10 payers paid within this long of finishing the
/// last step, clamped like every step's bar (brief §8.1), 24 hours without history.
fn pay_bar(durations: &mut [f64]) -> f64 {
    sort(durations);
    percentile(durations, 0.9).map_or(STALL_DEFAULT_SECONDS, |p| {
        p.clamp(STUCK_MIN_SECONDS, STUCK_MAX_SECONDS)
    })
}

struct Seat {
    user_key: i32,
    source: String,
    came_back: bool,
    walk: Walk,
    state: State,
    since: Micros,
    paid: bool,
}

/// The whole journey, as of `now`.
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn journey(facts: &Facts, now: Micros) -> Journey {
    let window_start = now - days(WINDOW_DAYS);
    let recent_start = now - days(RECENT_DAYS);

    let mut ordered: Vec<&Step> = facts.steps.iter().collect();
    ordered.sort_by_key(|s| s.position);
    let spine = Spine {
        index: ordered.iter().enumerate().map(|(i, s)| (s.id, i)).collect(),
        steps: ordered,
    };
    let bars = thresholds(facts, &timings_by_step(facts, now));
    let folds: HashMap<i32, &BillingFold> = facts.billing.iter().map(|f| (f.user_key, f)).collect();

    let mut completions: HashMap<i32, BTreeMap<usize, Micros>> = HashMap::new();
    for state in &facts.states {
        if let (Some(done), Some(i)) = (state.completed_at, spine.index.get(&state.step_id)) {
            if done <= now {
                completions
                    .entry(state.user_key)
                    .or_default()
                    .insert(*i, done);
            }
        }
    }

    // Who is in the picture: first seen in the window, billed in it, or paying now.
    let empty = BTreeMap::new();
    let mut seats = Vec::new();
    let mut pay_durations = Vec::new();
    for person in &facts.people {
        if person.first_seen_at > now {
            continue;
        }
        let fold = folds.get(&person.user_key).copied();
        let paid_at = match (fold.and_then(|f| f.first_paid_at), person.paid_at) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
        .filter(|at| *at <= now);
        let billed_recently = fold
            .and_then(|f| f.last_billing_at)
            .is_some_and(|at| at >= window_start);
        let walk = walk(
            person,
            completions.get(&person.user_key).unwrap_or(&empty),
            &spine,
            paid_at,
            now,
        );
        let (state, since, paid) = match paid_at {
            Some(at) => {
                let (state, since) = after_paying(fold, at, walk.idle_seconds);
                if let Some(arrived) = walk.arrived.get(spine.paid()) {
                    pay_durations.push(seconds_between(*arrived, at).max(0.0));
                }
                (state, since, true)
            }
            None => (
                State::Moving,
                walk.arrived.last().copied().unwrap_or(person.first_seen_at),
                false,
            ),
        };
        let active_customer = paid && state.is_paying();
        if person.first_seen_at < window_start && !billed_recently && !active_customer {
            continue;
        }
        seats.push(Seat {
            user_key: person.user_key,
            source: source_key(person.source.channel.as_deref()),
            came_back: person.came_back_at.is_some_and(|at| at <= now),
            walk,
            state,
            since,
            paid,
        });
    }

    // Moving, stuck or gone, for everyone not yet paid.
    let paid_bar = pay_bar(&mut pay_durations);
    #[allow(clippy::cast_precision_loss)]
    let quiet = (QUIET_DAYS * 86_400) as f64;
    for seat in seats.iter_mut().filter(|s| !s.paid) {
        let bar = spine
            .steps
            .get(seat.walk.at)
            .and_then(|step| bars.get(&step.id))
            .map_or(paid_bar, |t| t.stuck_elapsed_seconds);
        seat.state = if seat.walk.idle_seconds >= quiet {
            State::Left
        } else if seat.walk.idle_seconds > bar {
            State::Stuck
        } else {
            State::Moving
        };
    }

    // Money: what a typical first payment is, and who paid after reaching each node.
    let currency = main_currency(&facts.billing);
    let mut firsts: Vec<f64> = seats
        .iter()
        .filter(|s| s.paid)
        .filter_map(|s| folds.get(&s.user_key))
        .filter(|f| f.currency == currency)
        .filter_map(|f| f.first_amount)
        .map(|a| {
            #[allow(clippy::cast_precision_loss)]
            let a = a as f64;
            a
        })
        .collect();
    sort(&mut firsts);
    #[allow(clippy::cast_possible_truncation)]
    let typical = percentile(&firsts, 0.5).map(|m| m.round() as i64);

    // --- the spine -------------------------------------------------------------------
    let n = spine.paid();
    let mut counts = vec![Counts::default(); n + 1];
    // Per node: (recent through, recent mature, earlier through, earlier mature).
    let mut history = vec![(0usize, 0usize, 0usize, 0usize); n + 1];
    let mut payers_reached = vec![0usize; n + 1];
    for seat in &seats {
        let last = seat.walk.at.min(n);
        for i in 0..=last {
            let c = &mut counts[i];
            c.reached += 1;
            let through = seat.walk.at > i;
            if through {
                c.through += 1;
            }
            if seat.paid {
                payers_reached[i] += 1;
            }
            let mature = through || matches!(seat.state, State::Stuck | State::Left);
            if mature && !spine.optional(i) {
                let arrived = seat.walk.arrived[i];
                let h = &mut history[i];
                if arrived >= recent_start {
                    h.1 += 1;
                    h.0 += usize::from(through);
                } else {
                    h.3 += 1;
                    h.2 += usize::from(through);
                }
            }
        }
        // A comeback counts where they are now: it happened on the way here.
        if seat.came_back {
            counts[last].came_back += 1;
        }
        if seat.walk.at <= n {
            match seat.state {
                State::Moving => counts[seat.walk.at].moving += 1,
                State::Stuck => counts[seat.walk.at].stuck += 1,
                State::Left => counts[seat.walk.at].left += 1,
                _ => {}
            }
        }
    }

    let mut judgements: Vec<Judgement> = Vec::with_capacity(n + 1);
    for i in 0..=n {
        if spine.optional(i) {
            judgements.push(Judgement::unknown(
                "Optional: people may skip it, so nobody is counted as stuck here.".to_owned(),
            ));
            continue;
        }
        let (rt, rm, et, em) = history[i];
        let judged = if em >= MIN_PEOPLE && rm >= MIN_PEOPLE {
            compare(
                rt,
                rm,
                et,
                em,
                if i == n {
                    "went on to pay in the last 30 days"
                } else {
                    "got through in the last 30 days"
                },
                "in the 60 days before",
            )
        } else if i == n {
            // Paying is not like a product step: comparing it with sign-up or
            // onboarding says nothing. Without its own history it stays grey.
            compare(rt + et, rm + em, 0, 0, "went on to pay", "")
        } else {
            // Too little history: compare with the rest of the product's steps
            // (never with paying, which is a different kind of step).
            let (mut others_through, mut others_mature) = (0, 0);
            for (j, h) in history.iter().enumerate() {
                if j != i && j != n && !spine.optional(j) {
                    others_through += h.0 + h.2;
                    others_mature += h.1 + h.3;
                }
            }
            compare(
                rt + et,
                rm + em,
                others_through,
                others_mature,
                "got through",
                "across your other steps",
            )
        };
        judgements.push(judged);
    }

    let estimate = |i: usize, people: usize| -> Vec<Money> {
        let (Some(currency), Some(each)) = (currency.clone(), typical) else {
            return Vec::new();
        };
        let reached = counts[i].reached;
        if people == 0 || reached == 0 || payers_reached[i] < MIN_PAYERS_FOR_ESTIMATE {
            return Vec::new();
        }
        let share = rate(payers_reached[i], reached).unwrap_or(0.0);
        #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
        let minor = (people as f64 * share * each as f64).round() as i64;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let share_bp = (share * 10_000.0).round() as u32;
        vec![Money {
            currency,
            minor,
            basis: Basis::Estimate,
            people,
            share_bp: Some(share_bp),
            each: Some(each),
        }]
    };

    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    for i in 0..=n {
        let key = spine.key(i);
        let step = spine.steps.get(i);
        let column = i32::try_from(i + 1).unwrap_or(i32::MAX);
        let judgement = judgements[i].clone();
        nodes.push(Node {
            key: key.clone(),
            kind: if step.is_some() {
                NodeKind::Step
            } else {
                NodeKind::Paid
            },
            label: step.map_or_else(|| "Paid".to_owned(), |s| s.label.clone()),
            column,
            row: 0,
            step_id: step.map(|s| s.id),
            optional: spine.optional(i),
            people: counts[i].reached,
            counts: counts[i].clone(),
            judgement: judgement.clone(),
            money: Vec::new(),
        });
        if i < n {
            edges.push(Edge {
                from: key.clone(),
                to: spine.key(i + 1),
                kind: EdgeKind::Next,
                people: counts[i].through,
                judgement: judgement.clone(),
                money: Vec::new(),
            });
        }
        if spine.optional(i) {
            continue;
        }
        for (row, kind, state, people) in [
            (1, EdgeKind::Stuck, State::Stuck, counts[i].stuck),
            (2, EdgeKind::Left, State::Left, counts[i].left),
        ] {
            let leaf = format!("{key}:{}", state.key());
            let money = estimate(i, people);
            let leaf_judgement = if people == 0 {
                Judgement {
                    health: Health::Good,
                    severity: 0,
                    reason: "Nobody here now.".to_owned(),
                    rate: Some(0.0),
                    benchmark: None,
                }
            } else {
                judgement.clone()
            };
            nodes.push(Node {
                key: leaf.clone(),
                kind: NodeKind::Outcome,
                label: state.label().to_owned(),
                column,
                row,
                step_id: step.map(|s| s.id),
                optional: false,
                people,
                counts: Counts {
                    reached: people,
                    ..Counts::default()
                },
                judgement: leaf_judgement.clone(),
                money: money.clone(),
            });
            edges.push(Edge {
                from: key.clone(),
                to: leaf,
                kind,
                people,
                judgement: leaf_judgement,
                money,
            });
        }
    }

    // --- after paying ----------------------------------------------------------------
    let payers: Vec<&Seat> = seats.iter().filter(|s| s.paid).collect();
    let paid_column = i32::try_from(n + 2).unwrap_or(i32::MAX);
    for (row, state) in State::AFTER_PAYING.iter().enumerate() {
        let here: Vec<&&Seat> = payers.iter().filter(|s| s.state == *state).collect();
        let always = matches!(state, State::CardFailed | State::Cancelled);
        if here.is_empty() && !always {
            continue;
        }
        let money = sum_money(
            here.iter()
                .filter_map(|s| real_value(*state, folds.get(&s.user_key).copied())),
            Basis::Real,
        );
        let share = rate(here.len(), payers.len()).unwrap_or(0.0);
        let judgement = if !state.is_bad() || here.is_empty() {
            Judgement {
                health: Health::Good,
                severity: 0,
                reason: format!("{} of {} paying customers.", here.len(), payers.len()),
                rate: Some(share),
                benchmark: None,
            }
        } else {
            Judgement {
                health: Health::Bad,
                severity: if share >= OUTCOME_SEVERITY_SHARES[1] {
                    3
                } else if share >= OUTCOME_SEVERITY_SHARES[0] {
                    2
                } else {
                    1
                },
                reason: format!(
                    "{} of {} paying customers ({}).",
                    here.len(),
                    payers.len(),
                    pct(share)
                ),
                rate: Some(share),
                benchmark: None,
            }
        };
        let key = format!("{PAID_KEY}:{}", state.key());
        nodes.push(Node {
            key: key.clone(),
            kind: NodeKind::Outcome,
            label: state.label().to_owned(),
            column: paid_column,
            row: i32::try_from(row).unwrap_or(i32::MAX),
            step_id: None,
            optional: false,
            people: here.len(),
            counts: Counts {
                reached: here.len(),
                ..Counts::default()
            },
            judgement: judgement.clone(),
            money: money.clone(),
        });
        edges.push(Edge {
            from: PAID_KEY.to_owned(),
            to: key,
            kind: EdgeKind::Outcome,
            people: here.len(),
            judgement,
            money,
        });
    }

    // --- sources ---------------------------------------------------------------------
    let mut by_source: BTreeMap<String, Counts> = BTreeMap::new();
    for visitor in &facts.visitors {
        by_source
            .entry(source_key(visitor.source.channel.as_deref()))
            .or_default()
            .visitors += visitor.visitors;
    }
    for seat in &seats {
        let c = by_source.entry(seat.source.clone()).or_default();
        c.reached += 1;
        c.paid += usize::from(seat.paid);
    }
    // The biggest by name; the rest together. "No source" is always its own.
    let mut ranked: Vec<(String, Counts)> = by_source.into_iter().collect();
    ranked.sort_by(|a, b| {
        (b.1.visitors + b.1.reached)
            .cmp(&(a.1.visitors + a.1.reached))
            .then(a.0.cmp(&b.0))
    });
    let mut shown: Vec<(String, Counts)> = Vec::new();
    let mut other = Counts::default();
    let mut none: Option<Counts> = None;
    for (key, c) in ranked {
        if key == NO_SOURCE_KEY {
            none = Some(c);
        } else if shown.len() < SOURCES_SHOWN {
            shown.push((key, c));
        } else {
            other.visitors += c.visitors;
            other.reached += c.reached;
            other.paid += c.paid;
        }
    }
    if other.visitors + other.reached > 0 {
        shown.push((OTHER_SOURCES_KEY.to_owned(), other));
    }
    if let Some(c) = none {
        shown.push((NO_SOURCE_KEY.to_owned(), c));
    }
    let visitors_tracked = shown.iter().any(|(_, c)| c.visitors > 0);
    let total_arrivals: usize = shown.iter().map(|(_, c)| c.visitors + c.reached).sum();
    let total_people: usize = shown.iter().map(|(_, c)| c.reached).sum();
    let total_paid: usize = shown.iter().map(|(_, c)| c.paid).sum();
    let source_of: HashMap<i32, &str> = seats
        .iter()
        .map(|s| (s.user_key, s.source.as_str()))
        .collect();
    for (row, (key, c)) in shown.iter().enumerate() {
        let arrivals = c.visitors + c.reached;
        let signup = if visitors_tracked {
            compare(
                c.reached,
                arrivals,
                total_people - c.reached,
                total_arrivals - arrivals,
                "of visitors signed up",
                "from your other sources",
            )
        } else {
            Judgement::unknown(
                "Visits before sign-up are not tracked, so sign-up rates cannot be compared."
                    .to_owned(),
            )
        };
        let quality = compare(
            c.paid,
            c.reached,
            total_paid - c.paid,
            total_people - c.reached,
            "of people paid",
            "from your other sources",
        );
        let grouped = |s: &str| -> bool {
            if key == OTHER_SOURCES_KEY {
                !shown.iter().any(|(k, _)| k == s)
            } else {
                s == key
            }
        };
        let money = sum_money(
            payers
                .iter()
                .filter(|s| {
                    s.state.is_paying() && source_of.get(&s.user_key).is_some_and(|k| grouped(k))
                })
                .filter_map(|s| real_value(s.state, folds.get(&s.user_key).copied())),
            Basis::Real,
        );
        nodes.push(Node {
            key: key.clone(),
            kind: NodeKind::Source,
            label: source_label(key),
            column: 0,
            row: i32::try_from(row).unwrap_or(i32::MAX),
            step_id: None,
            optional: false,
            people: arrivals,
            counts: c.clone(),
            judgement: quality,
            money,
        });
        edges.push(Edge {
            from: key.clone(),
            to: spine.key(spine.settle(0)),
            kind: EdgeKind::Source,
            people: c.reached,
            judgement: signup,
            money: Vec::new(),
        });
    }

    // --- people and the summary ---------------------------------------------------------
    let mut people: Vec<Place> = seats
        .iter()
        .map(|seat| {
            let fold = folds.get(&seat.user_key).copied();
            let (node_key, value) = if seat.paid {
                (
                    format!("{PAID_KEY}:{}", seat.state.key()),
                    real_value(seat.state, fold).map(|(currency, minor)| Money {
                        currency,
                        minor,
                        basis: Basis::Real,
                        people: 1,
                        share_bp: None,
                        each: None,
                    }),
                )
            } else {
                let at = seat.walk.at.min(n);
                (spine.key(at), estimate(at, 1).into_iter().next())
            };
            let person = facts.people.iter().find(|p| p.user_key == seat.user_key);
            Place {
                user_key: seat.user_key,
                node_key,
                state: seat.state,
                since: seat.since,
                source_key: if shown.iter().any(|(k, _)| *k == seat.source) {
                    seat.source.clone()
                } else {
                    OTHER_SOURCES_KEY.to_owned()
                },
                furthest_position: seat.walk.furthest_position,
                came_back_at: person.and_then(|p| p.came_back_at),
                last_seen_at: person.and_then(|p| p.last_seen_at),
                value,
            }
        })
        .collect();
    people.sort_by_key(|p| p.user_key);

    let at_risk_states = [State::CardFailed, State::Cancelling, State::QuietPayer];
    let lost_states = [State::Cancelled, State::Refunded];
    let money_of = |states: &[State]| {
        sum_money(
            payers
                .iter()
                .filter(|s| states.contains(&s.state))
                .filter_map(|s| real_value(s.state, folds.get(&s.user_key).copied())),
            Basis::Real,
        )
    };
    let paying_states: Vec<State> = State::AFTER_PAYING
        .into_iter()
        .filter(|s| s.is_paying())
        .collect();
    let summary = Summary {
        window_days: WINDOW_DAYS,
        visitors: shown.iter().map(|(_, c)| c.visitors).sum(),
        people: seats.len(),
        paying: payers.iter().filter(|s| s.state.is_paying()).count(),
        main_currency: currency,
        paying_money: money_of(&paying_states),
        at_risk_money: money_of(&at_risk_states),
        lost_money: money_of(&lost_states),
    };

    Journey {
        as_of: now,
        nodes,
        edges,
        people,
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facts::{Source, StepState, VisitorCount};

    const H: i64 = 3_600_000_000;
    const NOW: Micros = 200 * 86_400_000_000;

    fn step(id: i32, position: i32) -> Step {
        Step {
            id,
            position,
            label: format!("Step {id}"),
            importance: Importance::Key,
            expected_seconds: None,
            stall_override_seconds: None,
        }
    }

    fn person(
        user_key: i32,
        first_seen: Micros,
        last_seen: Micros,
        channel: Option<&str>,
    ) -> Person {
        Person {
            user_key,
            first_seen_at: first_seen,
            signed_up_at: Some(first_seen),
            activated_at: None,
            paid_at: None,
            last_seen_at: Some(last_seen),
            source: Source {
                channel: channel.map(str::to_owned),
            },
            came_back_at: None,
        }
    }

    fn done(user_key: i32, step_id: i32, entered: Micros, completed: Micros) -> StepState {
        StepState {
            user_key,
            step_id,
            entered_at: Some(entered),
            completed_at: Some(completed),
            active_seconds: 60,
            last_event_at: Some(completed),
        }
    }

    fn paying(user_key: i32, at: Micros) -> BillingFold {
        BillingFold {
            user_key,
            first_paid_at: Some(at),
            first_amount: Some(2900),
            last_paid_at: Some(at),
            last_amount: Some(2900),
            currency: Some("usd".to_owned()),
            last_billing_at: Some(at),
            ..BillingFold::default()
        }
    }

    fn place(j: &Journey, user_key: i32) -> &Place {
        j.people
            .iter()
            .find(|p| p.user_key == user_key)
            .expect("placed")
    }

    fn node<'a>(j: &'a Journey, key: &str) -> &'a Node {
        j.nodes
            .iter()
            .find(|n| n.key == key)
            .unwrap_or_else(|| panic!("no node {key}"))
    }

    #[test]
    fn everyone_is_in_exactly_one_place() {
        let t0 = NOW - 10 * 86_400_000_000;
        let facts = Facts {
            steps: vec![step(1, 1), step(2, 2)],
            states: vec![
                done(1, 1, t0, t0 + H),
                done(1, 2, t0 + H, t0 + 2 * H),
                done(2, 1, t0, t0 + H),
                done(4, 1, NOW - 2 * H, NOW - H),
                done(5, 1, t0, t0 + H),
                done(5, 2, t0 + H, t0 + 2 * H),
            ],
            people: vec![
                person(1, t0, NOW - H, Some("google.com")),
                person(2, t0, NOW - 2 * 86_400_000_000, Some("google.com")),
                person(3, t0, t0, None),
                person(4, NOW - 2 * H, NOW - H / 2, Some("www.Google.com")),
                person(5, t0, NOW - H, Some("news.ycombinator.com")),
            ],
            billing: vec![
                BillingFold {
                    renewals: 1,
                    ..paying(1, t0 + 3 * H)
                },
                BillingFold {
                    failed_since: Some(NOW - 86_400_000_000),
                    failed_amount: Some(2900),
                    ..paying(5, t0 + 3 * H)
                },
            ],
            ..Facts::default()
        };
        let j = journey(&facts, NOW);

        assert_eq!(place(&j, 1).state, State::Renewed);
        assert_eq!(place(&j, 2).state, State::Stuck, "quiet two days on step 2");
        assert_eq!(place(&j, 2).node_key, "step:2");
        assert_eq!(place(&j, 3).state, State::Left, "quiet ten days on step 1");
        assert_eq!(place(&j, 3).node_key, "step:1");
        assert_eq!(place(&j, 4).state, State::Moving);
        assert_eq!(place(&j, 5).state, State::CardFailed);
        assert_eq!(place(&j, 5).node_key, "paid:card-failed");

        let first = node(&j, "step:1");
        assert_eq!((first.counts.reached, first.counts.through), (5, 4));
        assert_eq!(first.counts.left, 1);
        let second = node(&j, "step:2");
        assert_eq!((second.counts.reached, second.counts.through), (4, 2));
        assert_eq!((second.counts.stuck, second.counts.moving), (1, 1));
        assert_eq!(node(&j, "paid").counts.reached, 2);
        // Card failed is always drawn; so is cancelled, even at zero.
        assert_eq!(node(&j, "paid:cancelled").people, 0);
        let failed = node(&j, "paid:card-failed");
        assert_eq!(failed.judgement.health, Health::Bad);
        assert_eq!(failed.money[0].minor, 2900);
        // One site, one source, however its referrer was spelled.
        assert_eq!(node(&j, "source:google.com").counts.reached, 3);
        assert_eq!(j.summary.paying, 1);
        assert_eq!(j.summary.at_risk_money[0].minor, 2900);
    }

    #[test]
    fn a_step_worse_than_its_own_history_is_bad_and_too_few_is_grey() {
        let mut facts = Facts {
            steps: vec![step(1, 1), step(2, 2)],
            ..Facts::default()
        };
        // 50 people 31–89 days ago: 40 got through step 1. 50 in the last 30 days: 10 did.
        for k in 0..100 {
            let recent = k >= 50;
            let arrived = if recent {
                NOW - (20 * 86_400_000_000)
            } else {
                NOW - (60 * 86_400_000_000)
            };
            facts
                .people
                .push(person(k, arrived, arrived + 2 * H, Some("google.com")));
            let through = if recent { k < 60 } else { k < 40 };
            if through {
                facts.states.push(done(k, 1, arrived, arrived + H));
            }
        }
        let j = journey(&facts, NOW);
        let first = node(&j, "step:1");
        assert_eq!(first.judgement.health, Health::Bad);
        assert_eq!(first.judgement.severity, 3, "{}", first.judgement.reason);
        assert!(first.judgement.reason.contains("20%") && first.judgement.reason.contains("80%"));
        // Step 2 has 50 people at it and nobody through: but too few recent to tell.
        let mut small = facts.clone();
        small.people.truncate(10);
        let j = journey(&small, NOW);
        assert_eq!(node(&j, "step:1").judgement.health, Health::Unknown);
        assert!(node(&j, "step:1").judgement.reason.contains("Too few"));
    }

    #[test]
    fn stuck_and_gone_people_are_worth_an_estimate_only_with_enough_payers() {
        let t0 = NOW - 20 * 86_400_000_000;
        let mut facts = Facts {
            steps: vec![step(1, 1)],
            ..Facts::default()
        };
        // 10 payers and 10 who left at step 1: half of those who reached it paid.
        for k in 0..10 {
            facts.people.push(person(k, t0, t0 + H, None));
            facts.states.push(done(k, 1, t0, t0 + H));
            facts.billing.push(paying(k, t0 + 2 * H));
        }
        for k in 10..20 {
            facts.people.push(person(k, t0, t0, None));
        }
        let j = journey(&facts, NOW);
        let left = node(&j, "step:1:left");
        assert_eq!(left.people, 10);
        let money = &left.money[0];
        assert_eq!((money.basis, money.minor), (Basis::Estimate, 14_500));
        assert_eq!((money.share_bp, money.each), (Some(5000), Some(2900)));

        // Four payers is not enough to estimate from.
        facts.billing.truncate(4);
        let j = journey(&facts, NOW);
        assert!(node(&j, "step:1:left").money.is_empty());
    }

    #[test]
    fn sources_are_grouped_and_untracked_visits_are_not_judged() {
        let t0 = NOW - 5 * 86_400_000_000;
        let mut facts = Facts::default();
        for (k, site) in [
            "a.com", "b.com", "c.com", "d.com", "e.com", "f.com", "g.com", "h.com",
        ]
        .iter()
        .enumerate()
        {
            let k = i32::try_from(k).unwrap();
            facts.people.push(person(k, t0, t0, Some(site)));
        }
        facts.people.push(person(99, t0, t0, None));
        let j = journey(&facts, NOW);
        let sources: Vec<&str> = j
            .nodes
            .iter()
            .filter(|n| n.kind == NodeKind::Source)
            .map(|n| n.key.as_str())
            .collect();
        assert_eq!(sources.len(), SOURCES_SHOWN + 2);
        assert_eq!(sources[SOURCES_SHOWN], OTHER_SOURCES_KEY);
        assert_eq!(sources[SOURCES_SHOWN + 1], NO_SOURCE_KEY);
        let edge = j.edges.iter().find(|e| e.kind == EdgeKind::Source).unwrap();
        assert_eq!(edge.judgement.health, Health::Unknown);
        assert!(edge.judgement.reason.contains("not tracked"));

        // With visits tracked, a source that converts far worse is bad.
        facts.visitors = vec![
            VisitorCount {
                source: Source {
                    channel: Some("a.com".to_owned()),
                },
                visitors: 400,
            },
            VisitorCount {
                source: Source {
                    channel: Some("b.com".to_owned()),
                },
                visitors: 10,
            },
        ];
        for k in 100..140 {
            facts.people.push(person(k, t0, t0, Some("b.com")));
        }
        let j = journey(&facts, NOW);
        let a = j.edges.iter().find(|e| e.from == "source:a.com").unwrap();
        assert_eq!(a.judgement.health, Health::Bad, "{}", a.judgement.reason);
    }

    #[test]
    fn the_same_facts_give_the_same_journey() {
        let t0 = NOW - 3 * 86_400_000_000;
        let facts = Facts {
            steps: vec![step(1, 1)],
            states: vec![done(1, 1, t0, t0 + H)],
            people: vec![
                person(1, t0, t0 + H, Some("x.com")),
                person(2, t0, t0, None),
            ],
            ..Facts::default()
        };
        assert_eq!(journey(&facts, NOW), journey(&facts, NOW));
    }
}
