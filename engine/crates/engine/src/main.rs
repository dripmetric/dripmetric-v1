//! `dripmetric-engine`: one project, one run, one JSON line on stdout (M20).
//!
//! ```text
//! dripmetric-engine run --project <id> [--mode full|incremental] [--now <ISO 8601>] [--print funnel]
//! ```
//!
//! The worker runs it per project and reads the JSON line. `--now` is how time is
//! made a parameter (CLAUDE.md rule 9): the worker passes its own `now`, and a test
//! passes the simulated one. Without it, this binary — and only this binary — reads
//! the clock. On failure it prints `{"ok":false,"error":...}` and exits 1; the
//! message never contains a connection string or a key.

use dripmetric_journey::digest::Digest;
use dripmetric_journey::journey::Health;
use dripmetric_journey::{Facts, FunnelStep, Journey, Micros, Moment, funnel, journey, moments};
use dripmetric_store::runs::{RunRecord, last_watermark, lock_project, record, require_project};
use dripmetric_store::write::{Mode, refold_billing, write_journey, write_moments};
use dripmetric_store::{
    ConnectOptions, StoreError, connect, load, refuse_rls_bypass, with_project,
};
use serde_json::{Value, json};
use std::process::ExitCode;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

struct Args {
    project: i32,
    mode: Mode,
    now: Option<String>,
    print_funnel: bool,
}

fn parse(mut argv: impl Iterator<Item = String>) -> Result<Args, String> {
    if argv.next().as_deref() != Some("run") {
        return Err("usage: dripmetric-engine run --project <id> [--mode full|incremental] [--now <ISO 8601>] [--print funnel]".to_owned());
    }
    let mut args = Args {
        project: 0,
        mode: Mode::Incremental,
        now: None,
        print_funnel: false,
    };
    while let Some(flag) = argv.next() {
        let mut value = || argv.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--project" => {
                args.project = value()?
                    .parse()
                    .map_err(|_| "--project must be a number".to_owned())?;
            }
            "--mode" => {
                args.mode = match value()?.as_str() {
                    "full" => Mode::Full,
                    "incremental" => Mode::Incremental,
                    other => return Err(format!("--mode is full or incremental, not {other}")),
                };
            }
            "--now" => args.now = Some(value()?),
            "--print" => {
                let what = value()?;
                if what != "funnel" {
                    return Err(format!("--print takes funnel, not {what}"));
                }
                args.print_funnel = true;
            }
            other => return Err(format!("unknown flag {other}")),
        }
    }
    if args.project <= 0 {
        return Err("--project is required".to_owned());
    }
    Ok(args)
}

fn clock_now() -> Micros {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_micros()).unwrap_or(i64::MAX))
}

/// A fingerprint of every result the run produced, in a fixed order.
fn digest(facts: &Facts, steps: &[FunnelStep], map: &Journey, moments: &[Moment]) -> String {
    let mut d = Digest::new();
    let mut add = |value: &dyn erased::Json| d.write(value.json().as_bytes());
    for fold in &facts.billing {
        add(fold);
    }
    for step in steps {
        add(step);
    }
    for node in &map.nodes {
        add(node);
    }
    for edge in &map.edges {
        add(edge);
    }
    for place in &map.people {
        add(place);
    }
    add(&map.summary);
    for moment in moments {
        add(moment);
    }
    d.hex()
}

/// JSON for anything serializable, behind one object-safe trait.
mod erased {
    pub trait Json {
        fn json(&self) -> String;
    }
    impl<T: serde::Serialize> Json for T {
        fn json(&self) -> String {
            serde_json::to_string(self).unwrap_or_default()
        }
    }
}

fn run(args: &Args) -> Result<Value, StoreError> {
    let started = Instant::now();
    let mut client = connect(&ConnectOptions::from_env()?)?;
    refuse_rls_bypass(&mut client)?;

    let now = match &args.now {
        None => clock_now(),
        Some(text) => client
            .query_one(
                "SELECT (extract(epoch FROM $1::text::timestamptz) * 1000000)::int8",
                &[text],
            )?
            .get(0),
    };

    with_project(&mut client, args.project, |s| {
        require_project(s)?;
        lock_project(s)?;
        let previous = last_watermark(s)?;
        let refold = refold_billing(s, args.mode, previous)?;
        let facts = load::facts(s, now)?;
        let steps = funnel(&facts, now);
        let map = journey(&facts, now);
        write_journey(s, &map)?;
        let tracking = load::tracking_quiet(s, now)?;
        let list = moments(&map, &facts, &tracking, now);
        write_moments(s, &list)?;
        let digest = digest(&facts, &steps, &map, &list);
        let summary = serde_json::to_string(&map.summary).ok();
        let duration_ms = started.elapsed().as_millis();
        let run_id = record(
            s,
            &RunRecord {
                mode: args.mode,
                as_of: now,
                people: facts.people.len(),
                refolded: refold.refolded,
                watermark: refold.watermark,
                digest: &digest,
                duration_ms,
                summary: summary.as_deref(),
            },
        )?;
        let mut out = json!({
            "ok": true,
            "project": args.project,
            "runId": run_id,
            "mode": args.mode.as_str(),
            "asOf": now,
            "people": facts.people.len(),
            "refolded": refold.refolded,
            "digest": digest,
            "durationMs": duration_ms,
            "nodes": map.nodes.len(),
            "bad": map.nodes.iter().filter(|n| n.judgement.health == Health::Bad).count(),
            "moments": list.len(),
        });
        if args.print_funnel {
            out["funnel"] = serde_json::to_value(&steps).unwrap_or(Value::Null);
        }
        Ok(out)
    })
}

fn main() -> ExitCode {
    let args = match parse(std::env::args().skip(1)) {
        Ok(args) => args,
        Err(message) => {
            println!("{}", json!({ "ok": false, "error": message }));
            return ExitCode::from(2);
        }
    };
    match run(&args) {
        Ok(out) => {
            println!("{out}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            println!("{}", json!({ "ok": false, "error": error.to_string() }));
            ExitCode::FAILURE
        }
    }
}
