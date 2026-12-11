//! The run log (`journey_runs`).

use crate::write::Mode;
use crate::{Result, Scoped, ts, us};
use dripmetric_journey::ENGINE_VERSION;
use dripmetric_journey::time::Micros;

/// Refuses a project that does not exist (or was deleted) in plain words.
pub fn require_project(s: &mut Scoped<'_>) -> Result<()> {
    let rows = s.query(
        "SELECT 1 FROM projects WHERE id = $1 AND deleted_at IS NULL",
        &[&s.project_id()],
    )?;
    if rows.is_empty() {
        return Err(crate::StoreError::Config(format!(
            "There is no project {}.",
            s.project_id()
        )));
    }
    Ok(())
}

/// One run per project at a time: a transaction-scoped advisory lock, released when
/// the run commits or fails. A second run waits rather than racing the first over
/// the same folds.
pub fn lock_project(s: &mut Scoped<'_>) -> Result<()> {
    s.execute(
        "SELECT pg_advisory_xact_lock(hashtext('dripmetric-journey'), $1)",
        &[&s.project_id()],
    )?;
    Ok(())
}

/// The billing watermark of the last finished run, if there was one.
pub fn last_watermark(s: &mut Scoped<'_>) -> Result<Option<Micros>> {
    let sql = format!(
        "SELECT {} FROM journey_runs
          WHERE project_id = $1 AND finished_at IS NOT NULL
          ORDER BY id DESC LIMIT 1",
        us("billing_watermark")
    );
    let rows = s.query(&sql, &[&s.project_id()])?;
    Ok(rows.first().and_then(|row| row.get(0)))
}

pub struct RunRecord<'a> {
    pub mode: Mode,
    pub as_of: Micros,
    pub people: usize,
    pub refolded: usize,
    pub watermark: Option<Micros>,
    pub digest: &'a str,
    pub duration_ms: u128,
    /// The journey's headline numbers, as JSON.
    pub summary: Option<&'a str>,
}

pub fn record(s: &mut Scoped<'_>, run: &RunRecord<'_>) -> Result<i64> {
    let sql = format!(
        "INSERT INTO journey_runs (project_id, mode, as_of, engine_version, finished_at, people,
                                   refolded, billing_watermark, digest, duration_ms, summary)
         VALUES ($1, $2, {as_of}, $4, now(), $5, $6,
                 CASE WHEN $7::int8 IS NULL THEN NULL ELSE {watermark} END, $8, $9,
                 $10::text::jsonb)
         RETURNING id",
        as_of = ts(3),
        watermark = ts(7),
    );
    let people = i32::try_from(run.people).unwrap_or(i32::MAX);
    let refolded = i32::try_from(run.refolded).unwrap_or(i32::MAX);
    let duration = i32::try_from(run.duration_ms).unwrap_or(i32::MAX);
    let rows = s.query(
        &sql,
        &[
            &s.project_id(),
            &run.mode.as_str(),
            &run.as_of,
            &ENGINE_VERSION,
            &people,
            &refolded,
            &run.watermark,
            &run.digest,
            &duration,
            &run.summary,
        ],
    )?;
    Ok(rows[0].get(0))
}
