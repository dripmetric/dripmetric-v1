//! The journey engine's database side (M20).
//!
//! The same two walls as `packages/db/src/scope.ts`:
//!
//!  1. Every read and write goes through [`with_project`], which opens a transaction
//!     and sets `app.project_id` with a parameter. There is no other way to get a
//!     [`Scoped`] handle, so a query without a project cannot be written here either.
//!  2. Row-level security reads that setting. The engine refuses to run as a role that
//!     would skip it (a superuser or `BYPASSRLS`), so the wall cannot be stepped round
//!     by a misconfigured connection string.
//!
//! Statements are prepared, so the engine needs a direct or session-pooler
//! connection (port 5432), like the worker's pg-boss: `WORKER_DATABASE_URL`.

mod connect;
pub mod load;
pub mod runs;
pub mod write;

pub use connect::{ConnectOptions, connect};

use postgres::types::ToSql;
use postgres::{Client, Row, Transaction};
use std::fmt;

#[derive(Debug)]
pub enum StoreError {
    Db(postgres::Error),
    /// The connection settings are unusable; the message never contains a secret.
    Config(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            // The server's message and code, never its DETAIL line (which can quote row
            // values) and never the connection string.
            Self::Db(error) => match error.as_db_error() {
                Some(db) => write!(f, "database: {} ({})", db.message(), db.code().code()),
                None => write!(f, "database: {error}"),
            },
            Self::Config(message) => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<postgres::Error> for StoreError {
    fn from(error: postgres::Error) -> Self {
        Self::Db(error)
    }
}

pub type Result<T> = std::result::Result<T, StoreError>;

/// A transaction confined to one project. Only [`with_project`] makes one.
pub struct Scoped<'a> {
    tx: Transaction<'a>,
    project_id: i32,
}

impl Scoped<'_> {
    #[must_use]
    pub const fn project_id(&self) -> i32 {
        self.project_id
    }

    pub fn query(&mut self, sql: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Vec<Row>> {
        Ok(self.tx.query(sql, params)?)
    }

    pub fn execute(&mut self, sql: &str, params: &[&(dyn ToSql + Sync)]) -> Result<u64> {
        Ok(self.tx.execute(sql, params)?)
    }
}

/// Runs `f` confined to one project, inside one transaction, committed only if `f`
/// succeeds.
pub fn with_project<T>(
    client: &mut Client,
    project_id: i32,
    f: impl FnOnce(&mut Scoped<'_>) -> Result<T>,
) -> Result<T> {
    if project_id <= 0 {
        return Err(StoreError::Config(format!(
            "with_project needs a positive project id, got {project_id}"
        )));
    }
    let mut tx = client.transaction()?;
    // set_config with a parameter: a project id is never concatenated into SQL.
    tx.execute(
        "SELECT set_config('app.project_id', $1, true)",
        &[&project_id.to_string()],
    )?;
    let mut scoped = Scoped { tx, project_id };
    let out = f(&mut scoped)?;
    scoped.tx.commit()?;
    Ok(out)
}

/// Refuses a role that row-level security would not apply to.
pub fn refuse_rls_bypass(client: &mut Client) -> Result<()> {
    let row = client.query_one(
        "SELECT rolsuper OR rolbypassrls AS bypasses FROM pg_roles WHERE rolname = current_user",
        &[],
    )?;
    if row.get::<_, bool>("bypasses") {
        return Err(StoreError::Config(
            "The engine must connect as the application role (dripmetric_app), not as a role \
             that skips row-level security. Check WORKER_DATABASE_URL."
                .to_owned(),
        ));
    }
    Ok(())
}

/// SQL for "this timestamptz as microseconds since the epoch", exact.
#[must_use]
pub fn us(column: &str) -> String {
    format!("(extract(epoch FROM {column}) * 1000000)::int8")
}

/// SQL for "parameter `$n` (microseconds) as a timestamptz", exact.
#[must_use]
pub fn ts(param: usize) -> String {
    format!("(timestamptz 'epoch' + ${param}::int8 * interval '1 microsecond')")
}
