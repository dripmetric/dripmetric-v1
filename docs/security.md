# Security: what we protect, how, and what the review found

Dripmetric holds other businesses' customer data, reads their Stripe and DataFast
accounts, and copies all of it to two backup databases. This file is the threat model,
the controls that answer it, what the security reviews found and fixed, and what is
left for you to do. The list of Stripe permissions in §4 is written to be pasted into a
data processing agreement.

Every control below is in the code and tested. A line ending in a test file name
means that test fails if the control is removed.

---

## 1. What an attacker would want

| What                                        | Where it lives                                  | Why someone wants it                                   |
| ------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------ |
| A client's end users: emails, names, traits | `end_users`, encrypted columns                  | A customer list to sell, phish or poach                |
| A client's Stripe or DataFast key           | `sources.secret_ciphertext`, encrypted          | Read a business's payment history or traffic           |
| A client's revenue, leaks and journey       | events, leaks, audits, `journey_*`              | Competitive intelligence                               |
| A whole copy of the database                | the two backup databases                        | All of the above at once                               |
| A founder's session or sign-in link         | `founder_sessions`, `magic_link_tokens`, hashed | Everything that founder can see                        |
| Ownership of a client project               | `project_members`, `project_invites`            | Lock the client out of their own data                  |
| Our email sending                           | Resend, through `requestMagicLink`              | Flood an inbox, phish from our domain, burn our domain |
| An ingest key                               | `api_keys`, hashed                              | Write fake events into someone's numbers               |

Who might try: a stranger on the internet; a signed-in user of another project; a
client's former team member; and someone who gets a copy of the database, from the
main project or from a backup.

## 2. Controls that were already in place before M14

- **Tenant isolation, twice.** Every tenant query goes through `withProject()`; a
  query without a project cannot be written (`packages/db/src/__tests__/scoping.test.ts`).
  Under it, Postgres row-level security is on, forced and deny-by-default on every
  table with a `project_id` (`rls-coverage.test.ts`, added in this review, checks
  every such table, including any added later).
- **Masking on the server.** A free project's API responses and HTML never contain an
  email, name, user id or trait: `can(project, 'reveal_identity')` decides before
  rendering, and `pnpm screens` scans every rendered page for planted identities.
- **Encryption at rest** for end-user identity fields and connected keys: envelope
  encryption with `ENCRYPTION_KEYS`, versioned so a key can be rotated.
- **Nothing replayable is stored.** Sign-in links, sessions and ingest keys are 32
  random bytes; only their SHA-256 is stored.
- **Browser hardening:** a nonce-based Content-Security-Policy, `frame-ancestors
'none'`, `X-Frame-Options: DENY`, `Referrer-Policy`; the session cookie is
  `httpOnly`, `SameSite=Lax` and `Secure` in production.
- **Licences and supply chain:** `pnpm check:licenses` in CI; `pnpm audit` clean (§5).

## 3. Controls added since (M15 onwards)

- **Stripe is read-only by construction.** Only restricted keys (`rk_`) are accepted;
  a full secret key (`sk_`) is refused before it is stored, because it can move money.
  Our Stripe client sends `GET` only, to `api.stripe.com` only outside development,
  on paths matching `^/v1/[A-Za-z0-9_/]+$`, with a pinned API version. Errors are in
  our words; neither the key nor Stripe's own error text is ever logged, stored or
  shown (`stripe-client.test.ts`). Connecting is limited to five attempts per project
  per hour, so the connect form cannot be used to test stolen keys. The customer's
  free-text cancellation comment is never read, because it can name a person; only the
  reason picked from Stripe's fixed list is (`stripe-map.test.ts`).
- **DataFast is read-only and narrow.** Only a website key (`df_`) is accepted; an
  account token (`dft_`) is refused because it can reach every website on the account.
  The key is stored encrypted, never shown back, never logged; our client sends `GET`
  to `datafa.st` only, and nothing about a founder's customers is ever sent to
  DataFast. Five connection attempts an hour (`datafast-client.test.ts`).
- **The link to another tool carries a user id, so it follows masking.** The PostHog
  (or similar) link is built only where identity is revealed; `pnpm screens` checks it
  is absent from every free page and present on a paid one. The template must be
  `https`, name `{id}` exactly once and carry no user name or password
  (`person-link.test.ts`).
- **The journey engine cannot skip row-level security.** The Rust engine connects as
  the application role, sets the project scope itself and refuses a role that would
  bypass RLS; its errors never contain the connection string (`engine/README.md`).
- **Backups travel encrypted and stay encrypted.** Each backup database is reached over
  TLS verified against its own CA certificate, or not at all. The copy holds secrets
  still encrypted, so it is useless without `ENCRYPTION_KEYS`, which is never in it.
  On the backup database the copy lives outside `public` (Supabase's Data API never
  serves it), its tables have RLS on with no policies, and Supabase's API roles are
  refused. Errors name the database (A or B), never a host, user, password or row.
  `pnpm check:prod-env` refuses a backup that is the main database itself, on this
  machine, or unverified (`backup.test.ts`, `production-readiness.test.ts`).

## 4. Stripe: exactly what we read (for the DPA)

The client creates a **restricted key** in their Stripe dashboard with these
permissions set to **Read** and everything else at **None**:

| Stripe permission | What we use it for                                                       |
| ----------------- | ------------------------------------------------------------------------ |
| Events            | New payments, failures, cancellations, refunds and disputes, every 5 min |
| Customers         | Tying a payment to a person by the id the client's app sent us           |
| Checkout Sessions | Checkouts started and not finished                                       |
| Invoices          | 90 days of history, once, at connection                                  |
| Subscriptions     | Trials and subscription state in that history                            |
| PaymentIntents    | Why a first payment was declined (the decline code)                      |
| Charges           | The decline code on a failed charge                                      |
| Disputes          | Disputed payments, counted as money lost                                 |

We do **not** read or store card numbers, bank details, customer names or customer
email addresses from Stripe. We store amounts, currencies, times, Stripe's decline
codes and the client's own customer reference. The client can revoke the key in
Stripe at any time; the next poll records it and stops.

## 5. The security review after M19

Run over everything from M14 to M19 (the branch diff), plus a dependency audit and a
check of every table's row-level security. Each finding below was reproduced with a
test that failed before the fix and passes after. The operator console it reviewed was
removed on 2026-12-10 (`docs/decisions.md`); findings 1 and 4 are kept as history, and
their fixes still protect how owners and invitations work.

### Fixed

1. **A pending invitation could take a project back from its client.** _Severity:
   high, for this business._ The operator, while still owner during setup, could
   invite a second address of their own as owner; after handing the project to the
   client, signing in with that address made the operator owner again and the client
   a member, who could then be removed. The same flaw let any invitation outlive the
   authority of whoever sent it. Now, in one transaction at sign-in: an invitation
   counts only while its sender is still an owner; accepting an owner invitation
   cancels every other open invitation on the project; an invitation never lowers an
   owner; and owners can cancel invitations on the People page. Invitation emails now
   name the sender and say "if you do not know them, ignore this email". —
   `packages/db/src/members.ts`; `members.test.ts` (5 new tests; the two takeover
   tests were run against the old code and failed).
2. **The login form was a free mail-bomb.** Nothing limited how many sign-in links,
   invitations or new-client emails could be sent to an address. Now: 5 sign-in
   links per address per hour, 20 per network per hour from the login form, 20
   invitations per project per day, 10 new projects per person per day. Over the
   limit the login form says exactly what it says otherwise, so it still cannot be
   used to learn who has an account. — `packages/db/src/send-limits.ts`;
   `send-limits.test.ts`, `magic-link-limit.test.ts`.
3. **…and the first fix for it was itself a lockout.** It capped sign-in links across
   everyone at 300 an hour, so one person spraying 300 addresses would have locked
   every founder out for an hour. Replaced by the per-network limit (migration 0019).
4. **"Start a client" skipped the backups gate**, so a client project could be created
   before `BACKUPS_CONFIRMED`, against settled decision 1. —
   `apps/web/src/app/portfolio/actions.ts`.
5. **The founder account tables had no row-level security.** `founder_users`,
   `founder_sessions`, `magic_link_tokens` and `signup_attempts` relied on the code
   alone. Now RLS is on and forced: a scoped query sees only the founders on its own
   project and no sessions or sign-in links at all. — migration 0018;
   `rls-coverage.test.ts`.
6. **Sign-in records were kept forever**, including addresses typed by someone else.
   Now links and ended sessions are deleted after 7 days by the nightly sweep. —
   `pruneSignInRecords`.
7. **Two development-only dependency advisories** (`cross-spawn`, `minimatch`, via
   ESLint) pinned to fixed versions. `pnpm audit` reports no known vulnerabilities;
   nothing affected shipped to customers.

### Checked and found safe

The Stripe key's handling end to end; Stripe paths built from Stripe's own responses
(cannot traverse); the money audit and portfolio (aggregates and person keys only);
every server action (each goes through `withOwnedProject`; redirects stay on our
origin); every new SQL statement (parameterised); every email body (escaped); the share
link (format-checked, hashed, scoped, uniform "not found"); migrations 0014–0019 (RLS
and grants); the worker container (non-root, `.env` never copied in); CI (no untrusted
input in commands).

## 6. Risks we accept for now, and why

| Risk                                                                                             | Why accepted                                                                                                                                       | What would change it                                            |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Signing in accepts an invitation without a separate "accept" click                               | The client should not need two steps to own their own project; the email now names who sent it, and the owner can remove anyone on the People page | Any report of an unwanted invitation: then add an accept screen |
| The per-network limit trusts `x-forwarded-for`                                                   | On Vercel the platform sets it, so a visitor cannot choose it; the per-address limit stands beside it either way                                   | Hosting behind a proxy that passes the visitor's header through |
| Network hashes are plain SHA-256, which can be reversed for IPv4 by trying every address         | They are counted for one hour and deleted after 7 days; the 0012 guard does the same                                                               | Keeping them longer: then use a keyed hash                      |
| A project's name, chosen by whoever creates it, appears in invitation emails                     | Names are capped at 100–120 characters and emails are plain text; the email names the sender                                                       | Seeing it used for phishing: then refuse link-like names        |
| A distributed attacker (many networks) can still send sign-in links to many addresses, five each | Resend's own sending limits and our per-address cap bound the damage; real abuse would show in Resend's dashboard                                  | Seeing it: put a captcha on the login form                      |

## 7. What only you can do

`docs/setup.md` has these in order, with the commands.

- **Make both repositories private.** The code holds no secrets (CI's `check:fixtures`
  refuses key-shaped strings), but it is a map of exactly how payment data is read and
  stored.
- **Keep `ENCRYPTION_KEYS` and `AUTH_SECRET` in a password manager**, outside Vercel and
  the worker host. Losing `ENCRYPTION_KEYS` makes every stored key and email
  unreadable, in the main database and in every backup, by design.
- **Turn on two-factor sign-in** on GitHub, Vercel, all three Supabase accounts, the
  worker host, Resend, npm and your domain registrar. Any one of them is a way into
  every founder's data.
- **Have the data processing agreement list §4** and the sub-processors in
  `docs/setup.md`, step 15.
- **Re-run the review** before each change that touches sign-in, membership, Stripe,
  DataFast, backups or anything public: `/security-review` in Claude Code on the branch.
