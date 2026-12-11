//! Writing derived state. The engine writes only `journey_*` tables (the contract in
//! migration 0021), always inside the project's scope.

use crate::load::{BillingRow, billing_changed_since, billing_events};
use crate::{Result, Scoped, StoreError};
use dripmetric_journey::billing::{BillingEvent, fold};
use dripmetric_journey::rules::WATERMARK_OVERLAP_SECONDS;
use dripmetric_journey::time::{MICROS_PER_SECOND, Micros};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Full,
    Incremental,
}

impl Mode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Incremental => "incremental",
        }
    }
}

pub struct Refold {
    pub refolded: usize,
    pub watermark: Option<Micros>,
}

/// Brings `journey_billing` up to date.
///
/// Full: every fold is deleted and rebuilt from every billing event. Incremental: only
/// the people with a billing event received since the last watermark (less the
/// overlap) are refolded, from ALL of their billing events — so the result is the
/// same rows a full run writes.
pub fn refold_billing(
    s: &mut Scoped<'_>,
    mode: Mode,
    last_watermark: Option<Micros>,
) -> Result<Refold> {
    let (rows, watermark) = match (mode, last_watermark) {
        (Mode::Incremental, Some(last)) => {
            let since = last - WATERMARK_OVERLAP_SECONDS * MICROS_PER_SECOND;
            let changed = billing_changed_since(s, since)?;
            if changed.is_empty() {
                return Ok(Refold {
                    refolded: 0,
                    watermark: Some(last),
                });
            }
            let rows = billing_events(s, Some(&changed))?;
            let newest = rows.iter().map(|r| r.received_at).max();
            (rows, newest.map_or(last, |n| n.max(last)))
        }
        // A first run has nothing to be incremental from.
        _ => {
            s.execute(
                "DELETE FROM journey_billing WHERE project_id = $1",
                &[&s.project_id()],
            )?;
            let rows = billing_events(s, None)?;
            let newest = rows.iter().map(|r| r.received_at).max();
            match newest {
                Some(n) => (rows, n),
                None => {
                    return Ok(Refold {
                        refolded: 0,
                        watermark: None,
                    });
                }
            }
        }
    };

    let mut by_person: BTreeMap<i32, Vec<BillingEvent>> = BTreeMap::new();
    for BillingRow {
        user_key, event, ..
    } in rows
    {
        by_person.entry(user_key).or_default().push(event);
    }

    let mut keys = Vec::with_capacity(by_person.len());
    let mut folds = Vec::with_capacity(by_person.len());
    for (user_key, events) in &by_person {
        let folded = fold(*user_key, events);
        keys.push(*user_key);
        folds
            .push(serde_json::to_string(&folded).map_err(|error| {
                StoreError::Config(format!("could not encode a fold: {error}"))
            })?);
    }
    s.execute(
        "INSERT INTO journey_billing (project_id, user_key, fold)
         SELECT $1, t.user_key, t.fold::jsonb
           FROM unnest($2::int4[], $3::text[]) AS t(user_key, fold)
         ON CONFLICT (project_id, user_key) DO UPDATE SET fold = EXCLUDED.fold, folded_at = now()",
        &[&s.project_id(), &keys, &folds],
    )?;
    Ok(Refold {
        refolded: keys.len(),
        watermark: Some(watermark),
    })
}

/// An enum's serialized tag ("card-failed"), the same text the migration's CHECKs list.
fn tag<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

fn json<T: serde::Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value)
        .map_err(|error| StoreError::Config(format!("could not encode a result: {error}")))
}

fn int(value: usize) -> i32 {
    i32::try_from(value).unwrap_or(i32::MAX)
}

/// Replaces the project's journey with this one: nodes, edges and people, whole.
pub fn write_journey(s: &mut Scoped<'_>, journey: &dripmetric_journey::Journey) -> Result<()> {
    let project = s.project_id();
    for table in ["journey_people", "journey_edges", "journey_nodes"] {
        s.execute(
            &format!("DELETE FROM {table} WHERE project_id = $1"),
            &[&project],
        )?;
    }

    let n = &journey.nodes;
    let keys: Vec<&str> = n.iter().map(|x| x.key.as_str()).collect();
    let kinds: Vec<String> = n.iter().map(|x| tag(&x.kind)).collect();
    let labels: Vec<&str> = n.iter().map(|x| x.label.as_str()).collect();
    let cols: Vec<i32> = n.iter().map(|x| x.column).collect();
    let rows: Vec<i32> = n.iter().map(|x| x.row).collect();
    let step_ids: Vec<Option<i32>> = n.iter().map(|x| x.step_id).collect();
    let optional: Vec<bool> = n.iter().map(|x| x.optional).collect();
    let people: Vec<i32> = n.iter().map(|x| int(x.people)).collect();
    let counts = n
        .iter()
        .map(|x| json(&x.counts))
        .collect::<Result<Vec<_>>>()?;
    let health: Vec<String> = n.iter().map(|x| tag(&x.judgement.health)).collect();
    let severity: Vec<i16> = n.iter().map(|x| i16::from(x.judgement.severity)).collect();
    let reason: Vec<&str> = n.iter().map(|x| x.judgement.reason.as_str()).collect();
    let rate: Vec<Option<f64>> = n.iter().map(|x| x.judgement.rate).collect();
    let benchmark: Vec<Option<f64>> = n.iter().map(|x| x.judgement.benchmark).collect();
    let money = n
        .iter()
        .map(|x| json(&x.money))
        .collect::<Result<Vec<_>>>()?;
    s.execute(
        "INSERT INTO journey_nodes (project_id, key, kind, label, col, \"row\", step_id, optional,
                                    people, counts, health, severity, reason, rate, benchmark, money)
         SELECT $1, t.key, t.kind, t.label, t.col, t.r, t.step_id, t.optional, t.people,
                t.counts::jsonb, t.health, t.severity, t.reason, t.rate, t.benchmark, t.money::jsonb
           FROM unnest($2::text[], $3::text[], $4::text[], $5::int4[], $6::int4[], $7::int4[],
                       $8::bool[], $9::int4[], $10::text[], $11::text[], $12::int2[], $13::text[],
                       $14::float8[], $15::float8[], $16::text[])
             AS t(key, kind, label, col, r, step_id, optional, people, counts, health, severity,
                  reason, rate, benchmark, money)",
        &[
            &project, &keys, &kinds, &labels, &cols, &rows, &step_ids, &optional, &people, &counts,
            &health, &severity, &reason, &rate, &benchmark, &money,
        ],
    )?;

    let e = &journey.edges;
    let from: Vec<&str> = e.iter().map(|x| x.from.as_str()).collect();
    let to: Vec<&str> = e.iter().map(|x| x.to.as_str()).collect();
    let kinds: Vec<String> = e.iter().map(|x| tag(&x.kind)).collect();
    let people: Vec<i32> = e.iter().map(|x| int(x.people)).collect();
    let health: Vec<String> = e.iter().map(|x| tag(&x.judgement.health)).collect();
    let severity: Vec<i16> = e.iter().map(|x| i16::from(x.judgement.severity)).collect();
    let reason: Vec<&str> = e.iter().map(|x| x.judgement.reason.as_str()).collect();
    let rate: Vec<Option<f64>> = e.iter().map(|x| x.judgement.rate).collect();
    let benchmark: Vec<Option<f64>> = e.iter().map(|x| x.judgement.benchmark).collect();
    let money = e
        .iter()
        .map(|x| json(&x.money))
        .collect::<Result<Vec<_>>>()?;
    s.execute(
        "INSERT INTO journey_edges (project_id, from_key, to_key, kind, people, health, severity,
                                    reason, rate, benchmark, money)
         SELECT $1, t.f, t.t, t.kind, t.people, t.health, t.severity, t.reason, t.rate,
                t.benchmark, t.money::jsonb
           FROM unnest($2::text[], $3::text[], $4::text[], $5::int4[], $6::text[], $7::int2[],
                       $8::text[], $9::float8[], $10::float8[], $11::text[])
             AS t(f, t, kind, people, health, severity, reason, rate, benchmark, money)",
        &[
            &project, &from, &to, &kinds, &people, &health, &severity, &reason, &rate, &benchmark,
            &money,
        ],
    )?;

    let p = &journey.people;
    let users: Vec<i32> = p.iter().map(|x| x.user_key).collect();
    let nodes: Vec<&str> = p.iter().map(|x| x.node_key.as_str()).collect();
    let states: Vec<String> = p.iter().map(|x| tag(&x.state)).collect();
    let since: Vec<i64> = p.iter().map(|x| x.since).collect();
    let sources: Vec<&str> = p.iter().map(|x| x.source_key.as_str()).collect();
    let furthest: Vec<Option<i32>> = p.iter().map(|x| x.furthest_position).collect();
    let came_back: Vec<Option<i64>> = p.iter().map(|x| x.came_back_at).collect();
    let last_seen: Vec<Option<i64>> = p.iter().map(|x| x.last_seen_at).collect();
    let value_minor: Vec<Option<i64>> = p
        .iter()
        .map(|x| x.value.as_ref().map(|v| v.minor))
        .collect();
    let value_currency: Vec<Option<&str>> = p
        .iter()
        .map(|x| x.value.as_ref().map(|v| v.currency.as_str()))
        .collect();
    let value_basis: Vec<Option<String>> = p
        .iter()
        .map(|x| x.value.as_ref().map(|v| tag(&v.basis)))
        .collect();
    s.execute(
        "INSERT INTO journey_people (project_id, user_key, node_key, state, since, source_key,
                                     furthest_position, came_back_at, last_seen_at, value_minor,
                                     value_currency, value_basis)
         SELECT $1, t.u, t.n, t.s,
                timestamptz 'epoch' + t.since * interval '1 microsecond',
                t.src, t.furthest,
                timestamptz 'epoch' + t.back * interval '1 microsecond',
                timestamptz 'epoch' + t.seen * interval '1 microsecond',
                t.vm, t.vc, t.vb
           FROM unnest($2::int4[], $3::text[], $4::text[], $5::int8[], $6::text[], $7::int4[],
                       $8::int8[], $9::int8[], $10::int8[], $11::text[], $12::text[])
             AS t(u, n, s, since, src, furthest, back, seen, vm, vc, vb)",
        &[
            &project,
            &users,
            &nodes,
            &states,
            &since,
            &sources,
            &furthest,
            &came_back,
            &last_seen,
            &value_minor,
            &value_currency,
            &value_basis,
        ],
    )?;
    Ok(())
}

/// Replaces the project's moments with these, whole.
pub fn write_moments(s: &mut Scoped<'_>, moments: &[dripmetric_journey::Moment]) -> Result<()> {
    let project = s.project_id();
    s.execute(
        "DELETE FROM journey_moments WHERE project_id = $1",
        &[&project],
    )?;
    let m = moments;
    let keys: Vec<&str> = m.iter().map(|x| x.key.as_str()).collect();
    let kinds: Vec<String> = m.iter().map(|x| tag(&x.kind)).collect();
    let ranks: Vec<i32> = m.iter().map(|x| int(x.rank)).collect();
    let nodes: Vec<Option<&str>> = m.iter().map(|x| x.node_key.as_deref()).collect();
    let people: Vec<i32> = m.iter().map(|x| int(x.people)).collect();
    let since: Vec<Option<i64>> = m.iter().map(|x| x.since).collect();
    let latest: Vec<Option<i64>> = m.iter().map(|x| x.latest).collect();
    let urgency: Vec<i16> = m.iter().map(|x| x.urgency as i16).collect();
    let certainty: Vec<String> = m.iter().map(|x| tag(&x.certainty)).collect();
    let headline: Vec<&str> = m.iter().map(|x| x.headline.as_str()).collect();
    let detail: Vec<&str> = m.iter().map(|x| x.detail.as_str()).collect();
    let money = m
        .iter()
        .map(|x| json(&x.money))
        .collect::<Result<Vec<_>>>()?;
    s.execute(
        "INSERT INTO journey_moments (project_id, key, kind, rank, node_key, people, since, latest,
                                      urgency, certainty, headline, detail, money)
         SELECT $1, t.key, t.kind, t.rank, t.node, t.people,
                timestamptz 'epoch' + t.since * interval '1 microsecond',
                timestamptz 'epoch' + t.latest * interval '1 microsecond',
                t.urgency, t.certainty, t.headline, t.detail, t.money::jsonb
           FROM unnest($2::text[], $3::text[], $4::int4[], $5::text[], $6::int4[], $7::int8[],
                       $8::int8[], $9::int2[], $10::text[], $11::text[], $12::text[], $13::text[])
             AS t(key, kind, rank, node, people, since, latest, urgency, certainty, headline,
                  detail, money)",
        &[
            &project, &keys, &kinds, &ranks, &nodes, &people, &since, &latest, &urgency,
            &certainty, &headline, &detail, &money,
        ],
    )?;
    Ok(())
}
