//! Moments (M22): what on the map needs the founder, most important first.
//!
//! The map shows everything; a moment is the short list worth interrupting someone
//! for. Each one points at a place on the map (so a message can link straight to it),
//! says in one sentence what happened, carries the money at stake, and says how soon
//! it matters and how sure we are:
//!
//! | moment          | how soon     | how sure | money                               |
//! | --------------- | ------------ | -------- | ----------------------------------- |
//! | tracking quiet  | today        | likely   | none: every other number depends on it |
//! | card failed     | today        | sure     | the amounts that failed             |
//! | disputed        | today        | sure     | the amounts disputed                |
//! | step worse      | by severity  | likely   | estimate for its stuck and gone     |
//! | stuck now       | this week    | likely   | estimate, if 5+ people have paid    |
//! | cancelling      | this week    | sure     | what they pay now                   |
//! | source weaker   | when you can | likely   | what its people pay                 |
//! | quiet payers    | when you can | likely   | what they pay now                   |
//! | cancelled, refunded (last 7 days) | when you can | sure | what was lost        |
//!
//! Ranked tracking first, then by how soon, how sure, money in the main currency and
//! people: an order a founder can check by eye, rather than a weighted score nobody
//! can.
//!
//! People are grouped: "3 paying customers' cards failed" is one moment pointing at
//! the card-failed outcome, where the map lists the three. `latest` is the newest of
//! their dates, which is how a message knows something is new since it last wrote.

use crate::facts::Facts;
use crate::journey::{Basis, Health, Journey, Money, NodeKind, PAID_KEY, State};
use crate::rules::{NEWS_DAYS, PAYER_QUIET_DAYS, QUIET_DAYS};
use crate::time::{Micros, days};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MomentKind {
    TrackingQuiet,
    CardFailed,
    Disputed,
    StepWorse,
    StuckNow,
    Cancelling,
    SourceWeaker,
    QuietPayers,
    Cancelled,
    Refunded,
}

impl MomentKind {
    #[must_use]
    pub const fn key(self) -> &'static str {
        match self {
            Self::TrackingQuiet => "tracking-quiet",
            Self::CardFailed => "card-failed",
            Self::Disputed => "disputed",
            Self::StepWorse => "step-worse",
            Self::StuckNow => "stuck-now",
            Self::Cancelling => "cancelling",
            Self::SourceWeaker => "source-weaker",
            Self::QuietPayers => "quiet-payers",
            Self::Cancelled => "cancelled",
            Self::Refunded => "refunded",
        }
    }
}

/// How soon it matters. Stored as 3, 2, 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Urgency {
    WhenYouCan = 1,
    ThisWeek = 2,
    Today = 3,
}

/// How sure we are. A billing event is a fact; a pattern is likely.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Certainty {
    Likely = 1,
    Sure = 2,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moment {
    /// Stable across runs for the same thing: `card-failed`, `stuck-now:step:12`.
    pub key: String,
    pub kind: MomentKind,
    /// 1 is the most important.
    pub rank: usize,
    /// The place on the map it points at.
    pub node_key: Option<String>,
    pub people: usize,
    /// When the oldest of it began, and the newest.
    pub since: Option<Micros>,
    pub latest: Option<Micros>,
    pub urgency: Urgency,
    pub certainty: Certainty,
    /// One sentence, no money and no dates: the screen and the message add those in
    /// the founder's own currency format and time zone.
    pub headline: String,
    /// How it was worked out, in plain words (CLAUDE.md rule 7).
    pub detail: String,
    pub money: Vec<Money>,
}

/// An event that normally arrives and has stopped, from the tracking-health check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrackingQuiet {
    pub subject: String,
    pub detected_at: Micros,
    pub says: String,
    pub fix: String,
}

fn people(n: usize, one: &str, many: &str) -> String {
    if n == 1 {
        format!("1 {one}")
    } else {
        format!("{n} {many}")
    }
}

/// Money per currency from people's values, all real.
fn add_up<'a>(values: impl Iterator<Item = &'a Money>) -> Vec<Money> {
    let mut by: BTreeMap<String, (i64, usize)> = BTreeMap::new();
    for money in values {
        let entry = by.entry(money.currency.clone()).or_default();
        entry.0 += money.minor;
        entry.1 += 1;
    }
    by.into_iter()
        .map(|(currency, (minor, people))| Money {
            currency,
            minor,
            basis: Basis::Real,
            people,
            share_bp: None,
            each: None,
        })
        .collect()
}

fn in_main(money: &[Money], main: Option<&str>) -> i64 {
    money
        .iter()
        .filter(|m| Some(m.currency.as_str()) == main)
        .map(|m| m.minor)
        .sum()
}

struct Group {
    kind: MomentKind,
    node_key: String,
    urgency: Urgency,
    certainty: Certainty,
    one: &'static str,
    many: &'static str,
    detail: String,
}

/// Every moment true at `now`, ranked.
#[must_use]
pub fn moments(
    journey: &Journey,
    facts: &Facts,
    tracking: &[TrackingQuiet],
    now: Micros,
) -> Vec<Moment> {
    let mut out: Vec<Moment> = Vec::new();
    let news_since = now - days(NEWS_DAYS);

    for quiet in tracking.iter().filter(|q| q.detected_at <= now) {
        out.push(Moment {
            key: format!("{}:{}", MomentKind::TrackingQuiet.key(), quiet.subject),
            kind: MomentKind::TrackingQuiet,
            rank: 0,
            node_key: None,
            people: 0,
            since: Some(quiet.detected_at),
            latest: Some(quiet.detected_at),
            urgency: Urgency::Today,
            certainty: Certainty::Likely,
            headline: quiet.says.clone(),
            detail: quiet.fix.clone(),
            money: Vec::new(),
        });
    }

    // People after paying, grouped by what happened to them.
    let disputed: HashMap<i32, Micros> = facts
        .billing
        .iter()
        .filter_map(|f| {
            let at = f.disputed_at?;
            (at >= f.last_paid_at.unwrap_or(i64::MIN)).then_some((f.user_key, at))
        })
        .collect();
    let groups = |state: State, person: i32, since: Micros| -> Option<Group> {
        let paid = |s: State| format!("{PAID_KEY}:{}", s.key());
        match state {
            State::CardFailed => Some(Group {
                kind: MomentKind::CardFailed,
                node_key: paid(state),
                urgency: Urgency::Today,
                certainty: Certainty::Sure,
                one: "paying customer's card failed and nothing has been paid since",
                many: "paying customers' cards failed and nothing has been paid since",
                detail: "Their last payment failed and no payment has succeeded after it. \
                         The amount is what failed."
                    .to_owned(),
            }),
            State::Refunded if disputed.contains_key(&person) && since >= news_since => {
                Some(Group {
                    kind: MomentKind::Disputed,
                    node_key: paid(state),
                    urgency: Urgency::Today,
                    certainty: Certainty::Sure,
                    one: "customer disputed a payment",
                    many: "customers disputed a payment",
                    detail: format!(
                        "A dispute in the last {NEWS_DAYS} days. Your payment provider \
                         sets a deadline to answer it with evidence."
                    ),
                })
            }
            State::Refunded if since >= news_since => Some(Group {
                kind: MomentKind::Refunded,
                node_key: paid(state),
                urgency: Urgency::WhenYouCan,
                certainty: Certainty::Sure,
                one: "customer was refunded",
                many: "customers were refunded",
                detail: format!(
                    "Refunds in the last {NEWS_DAYS} days. The amount is what went back."
                ),
            }),
            State::Cancelled if since >= news_since => Some(Group {
                kind: MomentKind::Cancelled,
                node_key: paid(state),
                urgency: Urgency::WhenYouCan,
                certainty: Certainty::Sure,
                one: "customer cancelled",
                many: "customers cancelled",
                detail: format!(
                    "Cancellations in the last {NEWS_DAYS} days. The amount is what they \
                     paid each time."
                ),
            }),
            State::Cancelling => Some(Group {
                kind: MomentKind::Cancelling,
                node_key: paid(state),
                urgency: Urgency::ThisWeek,
                certainty: Certainty::Sure,
                one: "paying customer has scheduled a cancellation",
                many: "paying customers have scheduled a cancellation",
                detail: "They still pay until the period ends. The amount is what they pay \
                         each time."
                    .to_owned(),
            }),
            State::QuietPayer => Some(Group {
                kind: MomentKind::QuietPayers,
                node_key: paid(state),
                urgency: Urgency::WhenYouCan,
                certainty: Certainty::Likely,
                one: "paying customer has not used the product",
                many: "paying customers have not used the product",
                detail: format!(
                    "Paying, and no activity for {PAYER_QUIET_DAYS} days or more. People \
                     who pay and stop using a product are the ones most likely to cancel \
                     next. The amount is what they pay each time."
                ),
            }),
            _ => None,
        }
    };
    let mut grouped: BTreeMap<&'static str, (Group, Vec<&crate::journey::Place>)> = BTreeMap::new();
    for place in &journey.people {
        if let Some(group) = groups(place.state, place.user_key, place.since) {
            grouped
                .entry(group.kind.key())
                .or_insert_with(|| (group, Vec::new()))
                .1
                .push(place);
        }
    }
    for (_, (group, here)) in grouped {
        let since = here.iter().map(|p| p.since).min();
        let latest = here.iter().map(|p| p.since).max();
        let mut headline = people(here.len(), group.one, group.many);
        if group.kind == MomentKind::QuietPayers {
            headline.push_str(&format!(" for {PAYER_QUIET_DAYS} days or more"));
        }
        headline.push('.');
        out.push(Moment {
            key: group.kind.key().to_owned(),
            kind: group.kind,
            rank: 0,
            node_key: Some(group.node_key),
            people: here.len(),
            since,
            latest,
            urgency: group.urgency,
            certainty: group.certainty,
            headline,
            detail: group.detail,
            money: add_up(here.iter().filter_map(|p| p.value.as_ref())),
        });
    }

    // Steps that got worse, and people stuck at a step right now.
    let leaves: HashMap<&str, &crate::journey::Node> =
        journey.nodes.iter().map(|n| (n.key.as_str(), n)).collect();
    for node in journey
        .nodes
        .iter()
        .filter(|n| matches!(n.kind, NodeKind::Step | NodeKind::Paid) && !n.optional)
    {
        let at_paid = node.kind == NodeKind::Paid;
        let place = if at_paid {
            "after finishing every step, before paying".to_owned()
        } else {
            format!("at \u{201c}{}\u{201d}", node.label)
        };
        let stuck_leaf = leaves.get(format!("{}:{}", node.key, State::Stuck.key()).as_str());
        let left_leaf = leaves.get(format!("{}:{}", node.key, State::Left.key()).as_str());

        if node.judgement.health == Health::Bad {
            let urgency = match node.judgement.severity {
                3 => Urgency::Today,
                2 => Urgency::ThisWeek,
                _ => Urgency::WhenYouCan,
            };
            let lost: Vec<Money> = [stuck_leaf, left_leaf]
                .into_iter()
                .flatten()
                .flat_map(|n| n.money.iter().cloned())
                .collect();
            out.push(Moment {
                key: format!("{}:{}", MomentKind::StepWorse.key(), node.key),
                kind: MomentKind::StepWorse,
                rank: 0,
                node_key: Some(node.key.clone()),
                people: node.counts.stuck + node.counts.left,
                since: None,
                latest: None,
                urgency,
                certainty: Certainty::Likely,
                headline: format!(
                    "{} is doing worse: {}",
                    if at_paid {
                        "Paying".to_owned()
                    } else {
                        format!("\u{201c}{}\u{201d}", node.label)
                    },
                    lowercase_first(&node.judgement.reason)
                ),
                detail: "Worse means a gap of 5 points or more that is too big to be \
                         chance (95% sure). The amount is an estimate for the people \
                         stuck or gone here, shown only once 5 people who got this far \
                         have paid."
                    .to_owned(),
                money: merge(lost),
            });
        }

        if let Some(leaf) = stuck_leaf.filter(|l| l.people > 0) {
            let stuck: Vec<&crate::journey::Place> = journey
                .people
                .iter()
                .filter(|p| p.node_key == node.key && p.state == State::Stuck)
                .collect();
            out.push(Moment {
                key: format!("{}:{}", MomentKind::StuckNow.key(), node.key),
                kind: MomentKind::StuckNow,
                rank: 0,
                node_key: Some(leaf.key.clone()),
                people: leaf.people,
                since: stuck.iter().map(|p| p.since).min(),
                latest: stuck.iter().map(|p| p.since).max(),
                urgency: Urgency::ThisWeek,
                certainty: Certainty::Likely,
                headline: format!(
                    "{} stuck {place} right now.",
                    people(leaf.people, "person is", "people are")
                ),
                detail: format!(
                    "Stuck means quiet for longer than 9 in 10 people who got past this \
                     point took, and for less than {QUIET_DAYS} days (after that they \
                     count as gone). They can still be reached. The amount is an \
                     estimate: people × the share who went on to pay × a typical first \
                     payment."
                ),
                money: leaf.money.clone(),
            });
        }
    }

    // Sources that do worse than the others.
    for node in journey
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Source && n.judgement.health == Health::Bad)
    {
        out.push(Moment {
            key: format!("{}:{}", MomentKind::SourceWeaker.key(), node.key),
            kind: MomentKind::SourceWeaker,
            rank: 0,
            node_key: Some(node.key.clone()),
            people: node.people,
            since: None,
            latest: None,
            urgency: Urgency::WhenYouCan,
            certainty: Certainty::Likely,
            headline: format!(
                "People from {} pay less often: {}",
                node.label,
                lowercase_first(&node.judgement.reason)
            ),
            detail: "Compared with people from your other sources. Worth checking what \
                     that source promises against what they find."
                .to_owned(),
            // What its people pay now, as the map adds it up (Other included).
            money: node.money.clone(),
        });
    }

    rank(&mut out, journey.summary.main_currency.as_deref());
    out
}

fn lowercase_first(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        // Only when the sentence starts with a word, not a number or a quote.
        Some(c)
            if c.is_ascii_uppercase() && chars.clone().next().is_some_and(char::is_lowercase) =>
        {
            c.to_ascii_lowercase().to_string() + chars.as_str()
        }
        _ => text.to_owned(),
    }
}

/// One entry per currency and basis.
fn merge(items: Vec<Money>) -> Vec<Money> {
    let mut by: BTreeMap<(String, bool), Money> = BTreeMap::new();
    for m in items {
        let key = (m.currency.clone(), m.basis == Basis::Real);
        by.entry(key)
            .and_modify(|e| {
                e.minor += m.minor;
                e.people += m.people;
                if e.share_bp != m.share_bp {
                    e.share_bp = None;
                }
            })
            .or_insert(m);
    }
    by.into_values().collect()
}

/// Tracking first (every other number depends on it), then how soon, how sure,
/// money in the main currency, people, and the key so the order is total.
fn rank(moments: &mut [Moment], main: Option<&str>) {
    let tracking = |m: &Moment| m.kind == MomentKind::TrackingQuiet;
    moments.sort_by(|a, b| {
        tracking(b)
            .cmp(&tracking(a))
            .then(b.urgency.cmp(&a.urgency))
            .then(b.certainty.cmp(&a.certainty))
            .then(in_main(&b.money, main).cmp(&in_main(&a.money, main)))
            .then(b.people.cmp(&a.people))
            .then(a.key.cmp(&b.key))
    });
    for (i, m) in moments.iter_mut().enumerate() {
        m.rank = i + 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::billing::BillingFold;
    use crate::facts::{Importance, Person, Source, Step, StepState};
    use crate::journey::journey;

    const HOUR: Micros = 3_600_000_000;
    const DAY: Micros = 24 * HOUR;
    const NOW: Micros = 1_000 * DAY;

    fn facts(people: Vec<Person>, states: Vec<StepState>, billing: Vec<BillingFold>) -> Facts {
        Facts {
            steps: vec![Step {
                id: 1,
                position: 1,
                label: "Connect bank".to_owned(),
                importance: Importance::Key,
                expected_seconds: None,
                stall_override_seconds: None,
            }],
            states,
            frozen: Vec::new(),
            people,
            visitors: Vec::new(),
            billing,
        }
    }

    fn person(user_key: i32, first: Micros, last: Micros, paid: Option<Micros>) -> Person {
        Person {
            user_key,
            first_seen_at: first,
            signed_up_at: Some(first),
            activated_at: None,
            paid_at: paid,
            last_seen_at: Some(last),
            source: Source { channel: None },
            came_back_at: None,
        }
    }

    fn entered(user_key: i32, at: Micros, completed: Option<Micros>) -> StepState {
        StepState {
            user_key,
            step_id: 1,
            entered_at: Some(at),
            completed_at: completed,
            active_seconds: 60,
            last_event_at: Some(completed.unwrap_or(at)),
        }
    }

    fn fold(user_key: i32, paid: Micros, amount: i64) -> BillingFold {
        BillingFold {
            user_key,
            first_paid_at: Some(paid),
            first_amount: Some(amount),
            last_paid_at: Some(paid),
            last_amount: Some(amount),
            currency: Some("usd".to_owned()),
            last_billing_at: Some(paid),
            ..BillingFold::default()
        }
    }

    fn quiet(subject: &str) -> TrackingQuiet {
        TrackingQuiet {
            subject: subject.to_owned(),
            detected_at: NOW - 30 * HOUR,
            says: format!("No \"{subject}\" has arrived for 30 hours."),
            fix: "Check the code that sends it.".to_owned(),
        }
    }

    #[test]
    fn failed_cards_come_before_quiet_payers_and_tracking_before_both() {
        let mut people = Vec::new();
        let mut states = Vec::new();
        let mut billing = Vec::new();
        for k in 1..=3 {
            people.push(person(k, NOW - 40 * DAY, NOW - DAY, Some(NOW - 35 * DAY)));
            states.push(entered(k, NOW - 40 * DAY, Some(NOW - 39 * DAY)));
            let mut f = fold(k, NOW - 35 * DAY, 2900);
            f.failed_since = Some(NOW - 2 * DAY);
            f.failed_amount = Some(2900);
            billing.push(f);
        }
        for k in 4..=9 {
            // Quiet for 20 days: past the 14-day bar for a payer.
            people.push(person(
                k,
                NOW - 60 * DAY,
                NOW - 20 * DAY,
                Some(NOW - 50 * DAY),
            ));
            states.push(entered(k, NOW - 60 * DAY, Some(NOW - 59 * DAY)));
            billing.push(fold(k, NOW - 50 * DAY, 9900));
        }
        let f = facts(people, states, billing);
        let map = journey(&f, NOW);
        let list = moments(&map, &f, &[quiet("Signed Up")], NOW);

        let kinds: Vec<MomentKind> = list.iter().map(|m| m.kind).collect();
        assert_eq!(
            kinds,
            vec![
                MomentKind::TrackingQuiet,
                MomentKind::CardFailed,
                MomentKind::QuietPayers
            ]
        );
        let cards = &list[1];
        assert_eq!(cards.rank, 2);
        assert_eq!(cards.people, 3);
        assert_eq!(cards.node_key.as_deref(), Some("paid:card-failed"));
        assert_eq!(cards.money[0].minor, 3 * 2900);
        assert_eq!(cards.latest, Some(NOW - 2 * DAY));
        assert!(
            cards
                .headline
                .starts_with("3 paying customers' cards failed")
        );
        // More money at stake, but quiet payers are less urgent and less sure.
        assert_eq!(list[2].money[0].minor, 6 * 9900);
    }

    #[test]
    fn people_stuck_now_are_one_moment_per_step() {
        let mut people = Vec::new();
        let mut states = Vec::new();
        // Twenty got through in an hour; two have been sitting there for two days.
        for k in 1..=20 {
            people.push(person(k, NOW - 10 * DAY, NOW - 9 * DAY, None));
            states.push(entered(k, NOW - 10 * DAY, Some(NOW - 10 * DAY + HOUR)));
        }
        for k in 21..=22 {
            people.push(person(k, NOW - 2 * DAY, NOW - 2 * DAY, None));
            states.push(entered(k, NOW - 2 * DAY, None));
        }
        let f = facts(people, states, Vec::new());
        let map = journey(&f, NOW);
        let list = moments(&map, &f, &[], NOW);
        let stuck: Vec<&Moment> = list
            .iter()
            .filter(|m| m.kind == MomentKind::StuckNow)
            .collect();
        assert_eq!(stuck.len(), 1);
        assert_eq!(stuck[0].key, "stuck-now:step:1");
        assert_eq!(stuck[0].people, 2);
        assert_eq!(
            stuck[0].headline,
            "2 people are stuck at \u{201c}Connect bank\u{201d} right now."
        );
        // Nobody has paid, so there is no estimate to give.
        assert!(stuck[0].money.is_empty());
    }

    #[test]
    fn old_refunds_are_not_news_and_a_tracking_gap_after_now_is_ignored() {
        let mut f1 = fold(1, NOW - 60 * DAY, 2900);
        f1.refunded_at = Some(NOW - 30 * DAY);
        f1.refunded_amount = 2900;
        let mut f2 = fold(2, NOW - 20 * DAY, 2900);
        f2.disputed_at = Some(NOW - DAY);
        let f = facts(
            vec![
                person(1, NOW - 70 * DAY, NOW - 30 * DAY, Some(NOW - 60 * DAY)),
                person(2, NOW - 25 * DAY, NOW - DAY, Some(NOW - 20 * DAY)),
            ],
            vec![
                entered(1, NOW - 70 * DAY, Some(NOW - 69 * DAY)),
                entered(2, NOW - 25 * DAY, Some(NOW - 24 * DAY)),
            ],
            vec![f1, f2],
        );
        let map = journey(&f, NOW);
        let mut later = quiet("Paid");
        later.detected_at = NOW + HOUR;
        let list = moments(&map, &f, &[later], NOW);
        let kinds: Vec<MomentKind> = list.iter().map(|m| m.kind).collect();
        assert_eq!(kinds, vec![MomentKind::Disputed]);
        assert_eq!(list[0].urgency, Urgency::Today);
    }
    #[test]
    fn a_source_whose_people_pay_less_often_is_a_moment_with_what_they_pay() {
        let mut people = Vec::new();
        let mut states = Vec::new();
        let mut billing = Vec::new();
        for k in 1..=60 {
            let from_b = k > 30;
            let pays = if from_b { k <= 33 } else { k <= 20 };
            let mut p = person(k, NOW - 20 * DAY, NOW - DAY, pays.then_some(NOW - 15 * DAY));
            p.source.channel = Some(if from_b { "b.example" } else { "a.example" }.to_owned());
            people.push(p);
            states.push(entered(k, NOW - 20 * DAY, Some(NOW - 19 * DAY)));
            if pays {
                billing.push(fold(k, NOW - 15 * DAY, 2900));
            }
        }
        let f = facts(people, states, billing);
        let map = journey(&f, NOW);
        let list = moments(&map, &f, &[], NOW);
        let weaker: Vec<&Moment> = list
            .iter()
            .filter(|m| m.kind == MomentKind::SourceWeaker)
            .collect();
        assert_eq!(weaker.len(), 1);
        assert_eq!(weaker[0].key, "source-weaker:source:b.example");
        assert!(
            weaker[0]
                .headline
                .starts_with("People from b.example pay less often: 10%")
        );
        assert_eq!(weaker[0].money[0].minor, 3 * 2900);
    }
}
