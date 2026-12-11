//! The engine's two walls, proven against the real database (M20): `with_project`
//! confines every query, and row-level security holds even for SQL that forgets to
//! say which project. Needs the local Postgres (`pnpm db:up`, `pnpm db:migrate`).

use dripmetric_store::{ConnectOptions, StoreError, connect, refuse_rls_bypass, with_project};
use postgres::{Client, NoTls};

fn url(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_owned())
}

fn app() -> Client {
    connect(&ConnectOptions {
        url: url(
            "DATABASE_URL",
            "postgres://dripmetric_app:dripmetric_app@localhost:54329/dripmetric",
        ),
        ca_cert: None,
    })
    .expect("the app role connects")
}

fn admin() -> Client {
    Client::connect(
        &url(
            "ADMIN_DATABASE_URL",
            "postgres://dripmetric:dripmetric@localhost:54329/dripmetric",
        ),
        NoTls,
    )
    .expect("the admin role connects")
}

/// Two projects, each with one run row, made with the owner connection.
fn two_projects(admin: &mut Client) -> (i32, i32) {
    let mut ids = Vec::new();
    for name in ["engine scope A", "engine scope B"] {
        let id: i32 = admin
            .query_one(
                "INSERT INTO projects (name, masking_secret, masking_secret_key_id)
                 VALUES ($1, '\\x00'::bytea, 'test') RETURNING id",
                &[&name],
            )
            .expect("project")
            .get(0);
        admin
            .execute(
                "INSERT INTO journey_runs (project_id, mode, as_of, engine_version)
                 VALUES ($1, 'full', now(), 'test')",
                &[&id],
            )
            .expect("run row");
        ids.push(id);
    }
    (ids[0], ids[1])
}

#[test]
fn a_project_sees_only_its_own_rows() {
    let mut admin = admin();
    let (a, b) = two_projects(&mut admin);
    let mut client = app();
    refuse_rls_bypass(&mut client).expect("the app role is subject to RLS");

    // Without a scope, row-level security denies everything.
    let unscoped: i64 = client
        .query_one(
            "SELECT count(*) FROM journey_runs WHERE project_id = ANY($1)",
            &[&vec![a, b]],
        )
        .unwrap()
        .get(0);
    assert_eq!(unscoped, 0, "deny by default");

    // Inside A's scope, SQL that asks for both projects still sees only A.
    let seen: Vec<i32> = with_project(&mut client, a, |s| {
        let rows = s.query(
            "SELECT project_id FROM journey_runs WHERE project_id = ANY($1)",
            &[&vec![a, b]],
        )?;
        Ok(rows.iter().map(|r| r.get(0)).collect())
    })
    .unwrap();
    assert_eq!(seen, vec![a]);

    // And it cannot write into B.
    let write = with_project(&mut client, a, |s| {
        s.execute(
            "INSERT INTO journey_runs (project_id, mode, as_of, engine_version)
             VALUES ($1, 'full', now(), 'test')",
            &[&b],
        )
    });
    assert!(
        matches!(write, Err(StoreError::Db(_))),
        "row-level security refuses the write"
    );

    admin
        .execute("DELETE FROM projects WHERE id = ANY($1)", &[&vec![a, b]])
        .unwrap();
}

#[test]
fn a_project_id_must_be_positive() {
    let mut client = app();
    let result = with_project(&mut client, 0, |_| Ok(()));
    assert!(matches!(result, Err(StoreError::Config(_))));
}

#[test]
fn the_owner_role_is_refused() {
    let mut admin = admin();
    assert!(matches!(
        refuse_rls_bypass(&mut admin),
        Err(StoreError::Config(_))
    ));
}
