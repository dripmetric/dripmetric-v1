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
