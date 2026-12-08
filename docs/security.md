# Security: what we protect, how, and what the review found

Dripmetric holds other businesses' customer data and reads their Stripe accounts. This
file is the threat model, the controls that answer it, what the security review after
M19 found and fixed, and what is left for you to decide. The list of Stripe
permissions in §4 is written to be pasted into a client's data processing agreement.

Every control below is in the code and tested. A line ending in a test file name
means that test fails if the control is removed.

---

## 1. What an attacker would want

| What                                        | Where it lives                                  | Why someone wants it                                   |
| ------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------ |
| A client's end users: emails, names, traits | `end_users`, encrypted columns                  | A customer list to sell, phish or poach                |
| A client's Stripe restricted key            | `sources.secret_ciphertext`, encrypted          | Read a business's whole payment history                |
| A client's revenue and leak numbers         | events, leaks, audits, monthly reports          | Competitive intelligence                               |
| A founder's session or sign-in link         | `founder_sessions`, `magic_link_tokens`, hashed | Everything that founder can see                        |
| Ownership of a client project               | `project_members`, `project_invites`            | Lock the client out of their own data                  |
| Our email sending                           | Resend, through `requestMagicLink`              | Flood an inbox, phish from our domain, burn our domain |
| An ingest key                               | `api_keys`, hashed                              | Write fake events into someone's numbers               |

Who might try: a stranger on the internet; a signed-in user of another project; a
client's former team member; **the operator** (you, or whoever you hire), because the
service's promise is that the client owns their data and can remove us; and someone who
gets a copy of the database.

## 2. Controls that were already in place before M14

- **Tenant isolation, twice.** Every tenant query goes through `withProject()`; a
  query without a project cannot be written (`packages/db/src/__tests__/scoping.test.ts`).
  Under it, Postgres row-level security is on, forced and deny-by-default on every
  table with a `project_id` (`rls-coverage.test.ts`, added in this review, checks
  every such table, including any added later).
- **Masking on the server.** A free project's API responses and HTML never contain an
  email, name, user id or trait: `can(project, 'reveal_identity')` decides before
  rendering, and `pnpm screens` scans every rendered page for planted identities.
- **Encryption at rest** for end-user identity fields and Stripe keys: envelope
  encryption with `ENCRYPTION_KEYS`, versioned so a key can be rotated.
- **Nothing replayable is stored.** Sign-in links, sessions, ingest keys and report
  share links are 32 random bytes; only their SHA-256 is stored.
- **Browser hardening:** a nonce-based Content-Security-Policy, `frame-ancestors
'none'`, `X-Frame-Options: DENY`, `Referrer-Policy`; the session cookie is
  `httpOnly`, `SameSite=Lax` and `Secure` in production.
- **Licences and supply chain:** `pnpm check:licenses` in CI; `pnpm audit` clean (§5).

## 3. Controls added with the service (M15–M19)

- **Stripe is read-only by construction.** Only restricted keys (`rk_`) are accepted;
  a full secret key (`sk_`) is refused before it is stored, because it can move money.
  Our Stripe client sends `GET` only, to `api.stripe.com` only outside development,
  on paths matching `^/v1/[A-Za-z0-9_/]+$`, with a pinned API version. Errors are in
  our words; neither the key nor Stripe's own error text is ever logged, stored or
  shown (`stripe-client.test.ts`, 11 tests). Connecting is limited to five attempts per
  project per hour, so the connect form cannot be used to test stolen keys.
- **The client owns the project.** Only an owner invites, removes or hands over; an
  operator is a member and can never remove the client (`members.test.ts`).
- **Recommendations carry aggregates only.** Evidence is built on the server; any key
  that would identify a person is refused (`recommendations.test.ts`).
- **The monthly report's share link** is 90 days, hashed, opens only a SENT report,
  only for the project in the link, never shows the operator's note, and answers
  "not found" the same way for every failure. The page is `noindex` and sends no
  referrer (`scripts/screens.mjs` opens it signed out and scans it).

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
test that failed before the fix and passes after.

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
| The operator stays a member after handover and sees what the client connects                     | It is the service: the client hires us to do the work; the People page says so and removing us takes one click                                     | Nothing; it is the promise                                      |
| The per-network limit trusts `x-forwarded-for`                                                   | On Vercel the platform sets it, so a visitor cannot choose it; the per-address limit stands beside it either way                                   | Hosting behind a proxy that passes the visitor's header through |
| Network hashes are plain SHA-256, which can be reversed for IPv4 by trying every address         | They are counted for one hour and deleted after 7 days; the 0012 guard does the same                                                               | Keeping them longer: then use a keyed hash                      |
| A project's name, chosen by whoever creates it, appears in invitation emails                     | Names are capped at 100–120 characters and emails are plain text; the email names the sender                                                       | Seeing it used for phishing: then refuse link-like names        |
| A distributed attacker (many networks) can still send sign-in links to many addresses, five each | Resend's own sending limits and our per-address cap bound the damage; real abuse would show in Resend's dashboard                                  | Seeing it: put a captcha on the login form                      |

## 7. What only you can do

- **Make both repositories private** (founder decision 6). The code holds no secrets
  (CI's `check:fixtures` refuses key-shaped strings), but it is a map of exactly how
  client payment data is read and stored.
- **Keep `ENCRYPTION_KEYS` and `AUTH_SECRET` in a password manager**, outside Vercel.
  Losing `ENCRYPTION_KEYS` makes every stored Stripe key and email unreadable, by
  design.
- **Turn on two-factor sign-in** on GitHub, Vercel, Supabase, Resend, Stripe and your
  domain registrar. Any one of them is a way into every client.
- **Have the DPA list §4** and the sub-processors in `docs/founder-actions.md` §3.
- **Re-run the review** before each new milestone that touches sign-in, membership,
  Stripe or anything public: `/security-review` in Claude Code on the branch.
