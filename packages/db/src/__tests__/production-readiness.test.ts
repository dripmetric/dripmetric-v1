import { describe, expect, it } from 'vitest';
import { checkProductionEnv, STRIPE_PRODUCTION_API_BASE } from '../production-readiness.js';

/**
 * The go-live check (M14). Each case is a mistake that starts cleanly and fails
 * later, so the test names the mistake, not the rule.
 */

const GOOD_KEY = Buffer.alloc(32, 7).toString('base64');

const GOOD: Record<string, string> = {
  NODE_ENV: 'production',
  APP_URL: 'https://app.dripmetric.com',
  AUTH_SECRET: 'x'.repeat(48),
  ENCRYPTION_KEYS: `k2:${GOOD_KEY}`,
  DATABASE_URL: 'postgresql://dripmetric_app.ref:s3cret@aws-0-eu.pooler.supabase.com:6543/postgres',
  WORKER_DATABASE_URL:
    'postgresql://dripmetric_app.ref:s3cret@aws-0-eu.pooler.supabase.com:5432/postgres',
  DATABASE_CA_CERT: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
  RESEND_API_KEY: 're_live_placeholder',
  BACKUPS_CONFIRMED: 'true',
  BACKUP_A_DATABASE_URL:
    'postgresql://postgres.backupa:s3cret@aws-0-eu.pooler.supabase.com:5432/postgres',
  BACKUP_B_DATABASE_URL:
    'postgresql://postgres.backupb:s3cret@aws-0-us.pooler.supabase.com:5432/postgres',
  SENTRY_DSN: 'https://example.ingest.sentry.io/1',
};

function withEnv(overrides: Record<string, string | undefined>) {
  return checkProductionEnv({ ...GOOD, ...overrides });
}

describe('checkProductionEnv', () => {
  it('passes a complete production environment with no warnings', () => {
    const report = checkProductionEnv(GOOD);
    expect(report.problems).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('fails the committed .env.example placeholders', () => {
    const report = withEnv({
      AUTH_SECRET: 'dev-only-auth-secret-change-me-0000000000000000',
      ENCRYPTION_KEYS: 'k1:ZGV2LW9ubHktMzItYnl0ZS1rZXktZm9yLWxvY2FsISE=',
      DATABASE_URL: 'postgres://dripmetric_app:dripmetric_app@localhost:54329/dripmetric',
    });
    expect(report.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/AUTH_SECRET is the development placeholder/);
    expect(report.problems.join('\n')).toMatch(/development key from \.env\.example/);
    expect(report.problems.join('\n')).toMatch(/local database/);
    expect(report.problems.join('\n')).toMatch(/published development password/);
  });

  it('fails a remote database without a CA certificate', () => {
    const report = withEnv({ DATABASE_CA_CERT: undefined });
    expect(report.problems.join('\n')).toMatch(/DATABASE_CA_CERT is not set/);
  });

  it('fails an encryption key of the wrong length, and a duplicated key id', () => {
    const short = Buffer.alloc(16, 1).toString('base64');
    const report = withEnv({ ENCRYPTION_KEYS: `k1:${short},k1:${GOOD_KEY}` });
    expect(report.problems.join('\n')).toMatch(/16 bytes; AES-256-GCM needs 32/);
    expect(report.problems.join('\n')).toMatch(/uses the key id "k1" twice/);
  });

  it('fails a Slack client id with the in-app OAuth mock still wired in', () => {
    const report = withEnv({ SLACK_CLIENT_ID: '123.456', SLACK_OAUTH_BASE: undefined });
    expect(report.problems.join('\n')).toMatch(/SLACK_OAUTH_BASE still points at the in-app mock/);
  });

  it('fails a Stripe base URL that is not Stripe — a client key must go nowhere else', () => {
    const report = withEnv({ STRIPE_API_BASE: 'http://stripe-mock:12111' });
    expect(report.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/STRIPE_API_BASE/);

    expect(withEnv({ STRIPE_API_BASE: `${STRIPE_PRODUCTION_API_BASE}/` }).ok).toBe(true);
  });

  it('fails http links and a missing email key', () => {
    const report = withEnv({ APP_URL: 'http://app.dripmetric.com', RESEND_API_KEY: '' });
    expect(report.problems.join('\n')).toMatch(/must be https/);
    expect(report.problems.join('\n')).toMatch(/nobody can sign in/);
  });

  it('only warns when backups are unconfirmed, because test projects still work', () => {
    const report = withEnv({ BACKUPS_CONFIRMED: undefined });
    expect(report.ok).toBe(true);
    expect(report.warnings.join('\n')).toMatch(/only test projects can be created/);
  });

  it('refuses a backup that is not somewhere else, or would travel unverified', () => {
    const report = withEnv({
      // The primary's own project, reached as another user: still the same database.
      BACKUP_A_DATABASE_URL:
        'postgresql://postgres.ref:s3cret@aws-0-eu.pooler.supabase.com:5432/postgres',
      BACKUP_B_DATABASE_URL: 'postgres://dripmetric:dripmetric@localhost:54329/dripmetric_backup_b',
      BACKUP_INTERVAL_HOURS: '5',
    });
    const said = report.problems.join('\n');
    expect(said).toMatch(/BACKUP_A_DATABASE_URL is the primary database itself/);
    expect(said).toMatch(/BACKUP_B_DATABASE_URL points at a local database/);
    expect(said).toMatch(/BACKUP_INTERVAL_HOURS must be one of/);

    const unverified = withEnv({ DATABASE_CA_CERT: undefined, BACKUP_A_CA_CERT: undefined });
    expect(unverified.problems.join('\n')).toMatch(/BACKUP_A_CA_CERT is not set/);

    const twice = withEnv({ BACKUP_B_DATABASE_URL: GOOD['BACKUP_A_DATABASE_URL'] });
    expect(twice.problems.join('\n')).toMatch(/are the same database/);
  });

  it('warns about one backup database, or a confirmation with none', () => {
    const one = withEnv({ BACKUP_B_DATABASE_URL: undefined });
    expect(one.ok).toBe(true);
    expect(one.warnings.join('\n')).toMatch(/Only one backup database is set/);

    const none = withEnv({ BACKUP_A_DATABASE_URL: undefined, BACKUP_B_DATABASE_URL: undefined });
    expect(none.warnings.join('\n')).toMatch(/no backup database is set/);
  });

  it('warns when the worker would inherit the transaction pooler', () => {
    const report = withEnv({ WORKER_DATABASE_URL: undefined });
    expect(report.ok).toBe(true);
    expect(report.warnings.join('\n')).toMatch(/pg-boss uses advisory locks/);
  });

  it('never echoes a secret value into its report', () => {
    const secret = 'dev-only-but-actually-secret-value-1234567890';
    const report = withEnv({ AUTH_SECRET: secret });
    expect(JSON.stringify(report)).not.toContain(secret);
  });
});
