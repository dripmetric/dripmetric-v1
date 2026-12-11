//! Reading the facts. Queries only: no rules, no thresholds, no judgement — those are
//! the core's. Every query is inside a [`Scoped`] transaction, and every one names
//! `project_id = $1` as well, so RLS is the backstop and not the only wall.

use crate::{Result, Scoped, ts, us};
use dripmetric_journey::billing::{BillingEvent, BillingFold, BillingKind};
use dripmetric_journey::facts::{
    Facts, FrozenThreshold, Importance, Person, Source, Step, StepState, VisitorCount,
};
use dripmetric_journey::moments::TrackingQuiet;
use dripmetric_journey::rules::{QUIET_DAYS, WINDOW_DAYS};
use dripmetric_journey::time::Micros;

/// The channel by the funnel's own rule (`loadSegmentFacts` in
/// packages/ingest/src/funnel/facts.ts), except that "nothing at all" is NULL here and
/// the tree calls it "no source" rather than claiming it was direct.
const CHANNEL_SQL: &str = "CASE
    WHEN s.paid_click THEN 'paid: ' || coalesce(s.paid_network, 'unknown')
    WHEN s.utm_source IS NOT NULL THEN s.utm_source
    WHEN s.referrer_domain IS NOT NULL THEN s.referrer_domain
  END";

/// Where DataFast says this person first came from (M25), when the founder connected
/// it and DataFast answered: a campaign tag first, then the referring site, as
/// [`CHANNEL_SQL`] does. It comes BEFORE our own first session, because DataFast runs
/// on the marketing site, where the first visit happens; our SDK often starts at
/// signup inside the app, where the referrer is the founder's own site. A visit
/// DataFast saw as direct gives NULL here and falls back to ours.
const DATAFAST_CHANNEL_SQL: &str = "SELECT coalesce(dv.utm_source, dv.referrer_domain) AS channel
       FROM datafast_visitors dv
      WHERE dv.project_id = u.project_id AND dv.user_key = u.user_key AND dv.state = 'found'
        AND coalesce(dv.utm_source, dv.referrer_domain) IS NOT NULL
      ORDER BY dv.first_seen_at NULLS LAST, dv.seen_at
      LIMIT 1";

pub fn steps(s: &mut Scoped<'_>) -> Result<Vec<Step>> {
    let rows = s.query(
        "SELECT st.id, st.position, st.label, st.importance, st.expected_seconds, st.stall_override_seconds
           FROM funnel_steps st
           JOIN funnels f ON f.project_id = st.project_id AND f.id = st.funnel_id AND f.is_active
          WHERE st.project_id = $1
          ORDER BY st.position",
        &[&s.project_id()],
    )?;
    Ok(rows
        .iter()
        .map(|row| Step {
            id: row.get(0),
            position: row.get(1),
            label: row.get(2),
            importance: match row.get::<_, &str>(3) {
                "key" => Importance::Key,
                "optional" => Importance::Optional,
                _ => Importance::Normal,
            },
            expected_seconds: row.get::<_, Option<i32>>(4).map(i64::from),
            stall_override_seconds: row.get::<_, Option<i32>>(5).map(i64::from),
        })
        .collect())
}

pub fn states(s: &mut Scoped<'_>) -> Result<Vec<StepState>> {
    let sql = format!(
        "SELECT st.user_key, st.step_id, {}, {}, st.active_seconds, {}
           FROM user_step_state st
           JOIN end_users u ON u.project_id = st.project_id AND u.user_key = st.user_key
          WHERE st.project_id = $1 AND u.deleted_at IS NULL AND NOT u.internal
          ORDER BY st.user_key, st.step_id",
        us("st.first_entered_at"),
        us("st.first_completed_at"),
        us("st.last_event_at"),
    );
    let rows = s.query(&sql, &[&s.project_id()])?;
    Ok(rows
        .iter()
        .map(|row| StepState {
            user_key: row.get(0),
            step_id: row.get(1),
            entered_at: row.get(2),
            completed_at: row.get(3),
            active_seconds: i64::from(row.get::<_, i32>(4)),
            last_event_at: row.get(5),
        })
        .collect())
}

pub fn frozen(s: &mut Scoped<'_>) -> Result<Vec<FrozenThreshold>> {
    let rows = s.query(
        "SELECT step_id, completions, rushed_seconds::float8, stuck_active_seconds::float8,
                stuck_elapsed_seconds::float8, cooling_gap_seconds::float8
           FROM step_thresholds
          WHERE project_id = $1 AND frozen_by_change_id IS NOT NULL",
        &[&s.project_id()],
    )?;
    Ok(rows
        .iter()
        .map(|row| FrozenThreshold {
            step_id: row.get(0),
            completions: usize::try_from(row.get::<_, i32>(1)).unwrap_or(0),
            rushed_seconds: row.get(2),
            stuck_active_seconds: row.get(3),
            stuck_elapsed_seconds: row.get(4),
            cooling_gap_seconds: row.get(5),
        })
        .collect())
}

/// Every session with the person it belongs to: its own `user_key`, or the person an
/// anonymous visit was linked to for that moment (`anonymous_links` claims a window).
fn sessions_cte() -> String {
    format!(
        "linked AS (
           SELECT s.started_at, coalesce(s.user_key, l.user_key) AS user_key, s.anon_key,
                  {CHANNEL_SQL} AS channel
             FROM sessions s
             LEFT JOIN anonymous_links l
               ON s.user_key IS NULL AND l.project_id = s.project_id AND l.anon_key = s.anon_key
              AND s.started_at >= l.claims_from AND s.started_at < l.claims_to
            WHERE s.project_id = $1 AND s.started_at <= {now}
         )",
        now = ts(2),
    )
}

/// People seen up to `now`, with where they came from and whether they came back.
pub fn people(s: &mut Scoped<'_>, now: Micros) -> Result<Vec<Person>> {
    let sql = format!(
        "WITH {linked},
         per_person AS (
           SELECT user_key, started_at, channel,
                  started_at - lag(started_at) OVER (PARTITION BY user_key ORDER BY started_at) AS gap
             FROM linked WHERE user_key IS NOT NULL
         ),
         firsts AS (
           SELECT DISTINCT ON (user_key) user_key, channel, started_at
             FROM per_person ORDER BY user_key, started_at
         ),
         comebacks AS (
           SELECT user_key, max(started_at) AS came_back_at
             FROM per_person WHERE gap >= make_interval(days => $3::int)
            GROUP BY user_key
         )
         SELECT u.user_key,
                {first_seen},
                {signed_up}, {activated}, {paid}, {last_seen},
                coalesce(d.channel, f.channel, nullif(u.first_touch->>'referrerDomain', '')),
                {came_back}
           FROM end_users u
           LEFT JOIN firsts f ON f.user_key = u.user_key
           LEFT JOIN comebacks c ON c.user_key = u.user_key
           LEFT JOIN LATERAL ({datafast}) d ON true
          WHERE u.project_id = $1 AND u.deleted_at IS NULL AND NOT u.internal
            AND u.first_seen_at <= {now}
          ORDER BY u.user_key",
        linked = sessions_cte(),
        first_seen = us("least(u.first_seen_at, coalesce(f.started_at, u.first_seen_at))"),
        signed_up = us("u.signed_up_at"),
        activated = us("u.activated_at"),
        paid = us("u.paid_at"),
        last_seen = us("u.last_event_at"),
        came_back = us("c.came_back_at"),
        datafast = DATAFAST_CHANNEL_SQL,
        now = ts(2),
    );
    let quiet_days = i32::try_from(QUIET_DAYS).unwrap_or(7);
    let rows = s.query(&sql, &[&s.project_id(), &now, &quiet_days])?;
    Ok(rows
        .iter()
        .map(|row| Person {
            user_key: row.get(0),
            first_seen_at: row.get(1),
            signed_up_at: row.get(2),
            activated_at: row.get(3),
            paid_at: row.get(4),
            last_seen_at: row.get(5),
            source: Source {
                channel: row.get(6),
            },
            came_back_at: row.get(7),
        })
        .collect())
}

/// Visitors who never became a person, first seen in the window, counted by source.
pub fn visitors(s: &mut Scoped<'_>, now: Micros) -> Result<Vec<VisitorCount>> {
    let sql = format!(
        "WITH {linked},
         anonymous AS (
           SELECT DISTINCT ON (anon_key) anon_key, channel, started_at
             FROM linked
            WHERE anon_key IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM anonymous_links l
                               WHERE l.project_id = $1 AND l.anon_key = linked.anon_key)
            ORDER BY anon_key, started_at
         )
         SELECT channel, count(*)::int8
           FROM anonymous
          WHERE started_at > {now} - make_interval(days => $3::int)
          GROUP BY channel
          ORDER BY channel NULLS LAST",
        linked = sessions_cte(),
        now = ts(2),
    );
    let window = i32::try_from(WINDOW_DAYS).unwrap_or(90);
    let rows = s.query(&sql, &[&s.project_id(), &now, &window])?;
    Ok(rows
        .iter()
        .map(|row| VisitorCount {
            source: Source {
                channel: row.get(0),
            },
            visitors: usize::try_from(row.get::<_, i64>(1)).unwrap_or(0),
        })
        .collect())
}

pub fn billing(s: &mut Scoped<'_>) -> Result<Vec<BillingFold>> {
    let rows = s.query(
        "SELECT fold::text FROM journey_billing WHERE project_id = $1 ORDER BY user_key",
        &[&s.project_id()],
    )?;
    rows.iter()
        .map(|row| {
            serde_json::from_str(row.get::<_, &str>(0)).map_err(|error| {
                crate::StoreError::Config(format!(
                    "journey_billing holds a fold this engine cannot read: {error}"
                ))
            })
        })
        .collect()
}

/// Events that normally arrive and have stopped, from the tracking-health check
/// (`tracking_findings`, kept by the worker): open at `now`, so a replay of an older
/// `now` sees what was open then, as far as the table remembers.
pub fn tracking_quiet(s: &mut Scoped<'_>, now: Micros) -> Result<Vec<TrackingQuiet>> {
    let sql = format!(
        "SELECT subject, {detected}, says, fix
           FROM tracking_findings
          WHERE project_id = $1 AND kind = 'missing-event'
            AND detected_at <= {now}
            AND (resolved_at IS NULL OR resolved_at > {now})
          ORDER BY subject, detected_at",
        detected = us("detected_at"),
        now = ts(2),
    );
    let rows = s.query(&sql, &[&s.project_id(), &now])?;
    Ok(rows
        .iter()
        .map(|row| TrackingQuiet {
            subject: row.get(0),
            detected_at: row.get(1),
            says: row.get(2),
            fix: row.get(3),
        })
        .collect())
}

/// Everything one run needs. Billing comes from the folds already refolded.
pub fn facts(s: &mut Scoped<'_>, now: Micros) -> Result<Facts> {
    Ok(Facts {
        steps: steps(s)?,
        states: states(s)?,
        frozen: frozen(s)?,
        people: people(s, now)?,
        visitors: visitors(s, now)?,
        billing: billing(s)?,
    })
}

/// The canonical names the fold reads, for `= ANY($n)`.
#[must_use]
pub fn billing_names() -> Vec<&'static str> {
    BillingKind::ALL
        .iter()
        .map(|kind| kind.canonical())
        .collect()
}

/// One person's billing events, as read for folding.
pub struct BillingRow {
    pub user_key: i32,
    pub event: BillingEvent,
    pub received_at: Micros,
}

/// Billing events, all of them or only these people's, with the person each belongs to.
pub fn billing_events(s: &mut Scoped<'_>, only: Option<&[i32]>) -> Result<Vec<BillingRow>> {
    let sql = format!(
        "SELECT coalesce(e.user_key, l.user_key) AS user_key, {at}, n.canonical,
                CASE WHEN e.props->>'amount' ~ '^-?[0-9]+(\\.[0-9]+)?$'
                     THEN round((e.props->>'amount')::numeric)::int8 END,
                lower(nullif(e.props->>'currency', '')),
                {received}
           FROM events e
           JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
           LEFT JOIN anonymous_links l
             ON e.user_key IS NULL AND l.project_id = e.project_id AND l.anon_key = e.anon_key
            AND e.occurred_at >= l.claims_from AND e.occurred_at < l.claims_to
          WHERE e.project_id = $1 AND n.canonical = ANY($2::text[])
            AND coalesce(e.user_key, l.user_key) IS NOT NULL
            AND ($3::int4[] IS NULL OR coalesce(e.user_key, l.user_key) = ANY($3::int4[]))
          ORDER BY 1",
        at = us("e.occurred_at"),
        received = us("e.received_at"),
    );
    let names = billing_names();
    let only: Option<Vec<i32>> = only.map(<[i32]>::to_vec);
    let rows = s.query(&sql, &[&s.project_id(), &names, &only])?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            let kind = BillingKind::from_canonical(row.get::<_, &str>(2))?;
            Some(BillingRow {
                user_key: row.get(0),
                event: BillingEvent {
                    at: row.get(1),
                    kind,
                    amount: row.get(3),
                    currency: row.get(4),
                },
                received_at: row.get(5),
            })
        })
        .collect())
}

/// People with a billing event received after `since` (microseconds).
pub fn billing_changed_since(s: &mut Scoped<'_>, since: Micros) -> Result<Vec<i32>> {
    let sql = format!(
        "SELECT DISTINCT coalesce(e.user_key, l.user_key)
           FROM events e
           JOIN event_names n ON n.project_id = e.project_id AND n.id = e.name_id
           LEFT JOIN anonymous_links l
             ON e.user_key IS NULL AND l.project_id = e.project_id AND l.anon_key = e.anon_key
            AND e.occurred_at >= l.claims_from AND e.occurred_at < l.claims_to
          WHERE e.project_id = $1 AND n.canonical = ANY($2::text[])
            AND e.received_at > {since}
            AND coalesce(e.user_key, l.user_key) IS NOT NULL
          ORDER BY 1",
        since = ts(3),
    );
    let names = billing_names();
    let rows = s.query(&sql, &[&s.project_id(), &names, &since])?;
    Ok(rows.iter().map(|row| row.get(0)).collect())
}
