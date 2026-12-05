# Build plan · the done-for-you service

Proposed 5 December 2026. Status: **waiting for the founder's decisions** at the end of
this file. Nothing here changes `docs/decisions.md` Part 1 until the founder says yes.

---

## What we are building, in one paragraph

Founders buy the effect: more of their visitors become paying customers. Dripmetric
owns the cause. We set up the tracking for them, connect their payment provider
read-only, find where money is lost and why, hand them the exact change to make, and
then prove — with numbers that show how they were computed — whether it worked. One
operator (the founder of Dripmetric, at first) serves 15–25 client businesses. Clients
pay $249–499 a month (prices are a founder decision); the free self-serve level stays
as the way in. The service is how we earn now; every fix that repeats becomes a
template, and the templates become the product later.

## Why this order

Four rules set the sequence. Each milestone below says which rule put it there.

1. **Nothing touches real client data until it is safe and lawful.** Settled decision
   1 already gates real founder data on backups, and the code enforces it
   (`BACKUPS_CONFIRMED`). A service holds _other businesses' customers'_ data, so the
   bar is higher, not lower. This is why going live (M14) comes first.
2. **The first audit must show real money.** Today potential revenue is list price ×
   a count of people (`packages/engine/src/intent/didnt-pay.ts`). A prospect believes
   "$412 of your renewals failed last month" far more than "7 people × $49". So the
   Stripe connection (M15) comes before anything a client sees.
3. **Build only what lets one person serve 20 clients.** The audit page (M16), the
   operator console (M17), the recommendation loop (M18) and the monthly report (M19)
   each remove hours from the operator's month. Anything that does not is deferred.
4. **Manual first; automate the third time.** The first audits and fixes are done by
   hand inside the tool. When the same fix is written for a third client, it becomes a
   template. This keeps us from building features nobody needed.

## What already exists and is reused

The plan is mostly wiring. These are built, tested and proven in M0–M13:

| Need                                  | Existing piece                                                                                        | Where                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Track what people do                  | Browser and server SDKs, 76-event catalog                                                             | `packages/sdk`, `packages/catalog/src/events.ts`              |
| Join a payment to a person            | `stripeCustomerId` server-only trait, stored on `end_users.stripe_customer_id` with an index          | `packages/ingest/src/pipeline/identity.ts`, `0002_events.sql` |
| Bring in a third party's events       | Source adapters that verify, normalise, then call the **same** `handleBatch` the SDK uses             | `packages/ingest/src/adapters/`, `0011_sources.sql`           |
| Store a client's secret safely        | Envelope encryption with a key id beside each ciphertext (decision D4)                                | `packages/db/src/crypto.ts`                                   |
| Find leaks                            | Nine leak rules with episodes and resets; intent score; tracking health                               | `packages/engine/src/leaks/`, `intent/`, `health/`            |
| Prove a change worked                 | `changes` table with frozen thresholds; the Changes comparison that says "too early to tell" honestly | `0005_funnel.sql`, `packages/engine/src/reports/changes.ts`   |
| A recommendation slot                 | `suggested_actions` entitlement — exists, no UI yet                                                   | `packages/db/src/entitlements.ts`                             |
| Many people on one project            | `project_members` with `owner` / `member` roles                                                       | `0001_foundations.sql`                                        |
| Prospect projects that can be claimed | The free-audit flow: email in, unclaimed project, claim by email, expiry                              | `apps/web/src/app/audit/`, `packages/db/src/audit-flow.ts`    |
| Install instructions for any stack    | AI-coder prompt generator, 8 stacks                                                                   | `packages/engine/src/snippets/generate.ts`                    |
| Scheduled reports, sent once          | Weekly report with `report_runs` idempotency and local-time scheduling                                | `packages/engine/src/reports/weekly.ts`, `0009_alerts.sql`    |
| Hide identities unless paid           | `can(project, 'reveal_identity')`, masked serializers, the HTML scan in `pnpm screens`                | `packages/db/src/entitlements.ts`, `scripts/screens.mjs`      |
| Delete a person everywhere            | `deleteUser`, verified against `information_schema` so new tables are covered automatically           | `packages/ingest/src/delete-user.ts`                          |
| Demo data that is labelled            | Simulator with personas and a truth file                                                              | `packages/sim`                                                |

---

## M14 · Go live, safely

**Rule 1.** Estimate: 3–5 days, most of it in the founder's own accounts.

**Why first.** Outreach can start today, but the first real audit cannot happen until
the app is deployed, backups exist and the install code works. Today none of the three
is true: the founder app is not deployed, `BACKUPS_CONFIRMED` is unset, and
`npm install dripmetric` installs the retired v1 drip-email SDK (`apps/site/LAUNCH.md`
§1), so a client following our install guide would fail on step one.

**Build and do** (the steps already exist in `docs/publishing.md`; this milestone runs
them for real):

1. **Database.** Supabase project, migrations, the CA certificate, the app and site
   roles (`docs/publishing.md` Step 2). Backups by one of the two routes settled in
   decision 1: Supabase Pro, or the shadow copy built in M13 on a small VM.
2. **Web app** on Vercel at `app.dripmetric.com` (Step 3), same region as the database
   — `docs/cost.md` measured ingest as round-trip bound, so region is the biggest
   performance choice.
3. **Worker** on an always-on host (Step 4). The leak sweeps run every five minutes;
   a sleeping host misses them.
4. **Email.** Resend with a verified sending domain, so magic links and reports arrive.
5. **SDK 3.0.0.** Bump `packages/sdk`, publish, deprecate the v1 line with the command
   in `LAUNCH.md`. Update the install guide's version.
6. **Error reporting.** Attach Sentry through the existing `setErrorReporter` seam
   (Step 5). Optional for a demo; not optional once a client depends on us.
7. **Operator alerts only.** Register the real Slack app for the operator's own
   workspace. Clients do not need chat alerts in this model — they get the monthly
   report — so client-side Slack and Discord installs wait.
8. **Legal (founder, with a lawyer).** Real terms, privacy policy and a data processing
   agreement. Until these exist, the same gate applies: no client data.
9. **One restore drill on production** before the first client, logged in
   `docs/runbook.md` as the existing drills are.

**Not in scope:** paid plans in the product, client Slack, any new feature.

**Exit checks**

- [ ] creating a live project in production is refused before `BACKUPS_CONFIRMED=true`
      and accepted after (the guard from M13, exercised in production)
- [ ] `npm view dripmetric version` prints `3.0.0`, and the install guide's code runs
      against the production host from a clean directory
- [ ] a magic-link email arrives from the verified domain
- [ ] a restore drill entry dated this week is in `docs/runbook.md`
- [ ] `pnpm verify` green

---

## M15 · Stripe, read-only

**Rule 2.** Estimate: 6–8 days.

**Why now.** The audit's credibility depends on real amounts. Stripe first because it
is the largest pool of self-serve businesses, it gives the most detailed failure reasons
(other providers share coarser decline data), and the schema already carries its join
key. The catalog was written with this layer in mind: its event descriptions name the
Stripe events each one comes from ("Stripe invoice.payment_failed after at least one
payment").

**Design decisions, with reasons**

- **Access: a restricted key the client creates with read-only permissions.** We only
  ever send GET requests. The client can see exactly what we can read and revoke it in
  one click. Stripe Connect or a Stripe App would be smoother but needs Stripe's review;
  that is a distribution move for later (M20), not a blocker now.
- **Transport: poll Stripe's Events API from the worker every five minutes, plus a
  one-time 90-day backfill.** Polling needs only read permission, so the client does
  not configure a webhook endpoint. Stripe keeps events retrievable for about 30 days
  (confirm against Stripe's docs at build time), so a missed poll heals itself. The
  backfill reads the list endpoints (customers, subscriptions, invoices, checkout
  sessions, failed payment intents) so an audit has three months of money on day one
  instead of waiting for new data.
- **One pipeline.** The worker maps Stripe objects to canonical messages and calls the
  same `handleBatch` the SDK and the M12 adapters use. Dedupe, validation, rate limits
  and audit logging stay identical. A fix to the pipeline fixes every path.
- **No new event names.** Every Stripe fact maps onto an existing catalog event, so
  settled decision 16 holds. Which provider an event came from is the source kind,
  exactly as M12 stamps `segment`, `rudderstack` or `posthog`.
- **Money stays minor units plus currency.** No currency conversion. Reports group by
  currency. (Hard invariant in `CLAUDE.md`.)
- **Time is a parameter.** The mapping functions are pure and take `now`, like every
  engine function (rule 9).

**The mapping** (the right-hand column is the catalog's own description of each event):

| Stripe                                                | Canonical event                | Catalog's job for it                                          |
| ----------------------------------------------------- | ------------------------------ | ------------------------------------------------------------- |
| `checkout.session.completed`                          | Checkout Completed             | "Stripe checkout.session.completed with an amount above zero" |
| `checkout.session.expired`                            | Checkout Abandoned             | fallback only — our 2-hour rule stays primary                 |
| `payment_intent.payment_failed` on a checkout         | Checkout Payment Declined      | "with the bank's decline code"                                |
| first `invoice.paid` with amount > 0                  | Subscription Started           | "THE PAID EVENT … trials create zero-amount invoices"         |
| later `invoice.paid`                                  | Subscription Renewed           |                                                               |
| `invoice.payment_failed` after one payment            | Payment Failed                 | "Stripe invoice.payment_failed after at least one payment"    |
| `invoice.paid` after a failure                        | Payment Recovered              | "Stripe invoice.paid after a failure"                         |
| `customer.subscription.updated`, cancel at period end | Cancellation Scheduled         |                                                               |
| `customer.subscription.deleted`                       | Subscription Cancelled         |                                                               |
| `customer.subscription.trial_will_end`                | Trial Ending Soon              |                                                               |
| `charge.refunded` / `charge.dispute.created`          | Refund Issued / Dispute Opened |                                                               |

A failed first charge at trial end is not a `Payment Failed` (the catalog reserves that
for customers who have paid before). It feeds the existing `trial-ended-unpaid` leak,
with the decline code kept for the report. The exact shape is decided in the milestone
and logged in `docs/decisions.md`.

**Who paid: the identity join**, in order:

1. `client_reference_id` or `metadata.userId` on the checkout session or subscription —
   our install guide already tells founders to pass it.
2. `end_users.stripe_customer_id`, which the founder's server sets through `identify`.
3. Otherwise the payment is kept against the Stripe customer and linked later when the
   founder's server sends `stripeCustomerId`. Unlinked money still counts in totals and
   is shown as "not linked to a person", never silently dropped.

**Storage.** Migration 0014 widens `sources.kind` to include `stripe`; the restricted key
goes in the existing encrypted `secret_ciphertext` column; a cursor column remembers the
last event read. One live Stripe source per project, as for the other kinds.

**Pacing.** The ingest token bucket refills at 200 events/second with a 2,000 burst
(`docs/cost.md`). The backfill paces itself under it — the load-test correction of
3 November is exactly what happens to a job that assumes the burst is the rate.

**Tests** mock Stripe's HTTP API with recorded payloads, as M10 mocks Slack. The
simulator gains a Stripe emitter, so the same journeys can arrive either as SDK paid
events or as Stripe objects.

**Not in scope:** webhooks from Stripe, Stripe Connect, Paddle or any other provider,
currency conversion.

**Exit checks**

- [ ] the same simulated journeys loaded once through the SDK's own paid events and
      once through the Stripe connector produce the same canonical events and the same
      leaks (the M12 proof, applied to money)
- [ ] running the backfill twice, and the backfill overlapping the live poll, changes
      nothing
- [ ] a key that does not authenticate is refused before it is stored, and no log line
      or error message contains the key (a test scans them)
- [ ] a 90-day backfill of a seeded account completes under the rate limit; the time is
      measured and recorded in `docs/cost.md`
- [ ] `deleteUser` removes every Stripe-derived row for a person (the M11 schema check
      covers it automatically)
- [ ] potential revenue shows real amounts with the formula beside them when Stripe is
      connected, and the list-price formula when it is not (decision 14 holds)

---

## M16 · The audit

**Rules 2 and 3.** Estimate: 4–5 days.

**Why now.** This is what the operator shows in the 30-minute sales call. It also
becomes the first section of every monthly report, so nothing here is throwaway.

**Build**

1. **An audit page per project, printable to PDF from the browser.** It answers four
   questions in this order:
   - how much money was lost or is at stake in the last 30 and 90 days, by cause;
   - the three biggest causes, with the evidence count behind each;
   - how sure we are, using the engine's own "too early to tell" thresholds;
   - whether the data is complete, from tracking health: "these events are missing",
     "these payments are not linked to a person".
     Every money figure has its formula beside it. No new maths: it reads the leak,
     funnel, intent and Changes functions that already exist.
2. **Masking stays on for prospects.** A prospect's project is on the free plan, so the
   audit shows masked tags. That is a selling point ("we never show you a name you did
   not pay to see"), and `can()` enforces it without a special case.
3. **A demo audit** generated by `pnpm sim`, labelled "simulated data" on every screen
   (rule 7), for calls before a prospect has connected anything.
4. **The setup kit for done-for-you installs.** Two additions to the prompt generator:
   - a prompt to paste into AI app builders (Lovable, Replit, Bolt, Cursor);
   - a server snippet that passes `client_reference_id` to Stripe Checkout, because
     that one line is what turns "a payment" into "this person's payment".
5. **"Ready for audit" status** combining the existing coverage checklist (M5) and
   tracking health, so the operator knows when a week of data is enough to call.

**Not in scope:** client logins to view the audit (it is shared by link or PDF), editing
the audit text in the product.

**Exit checks**

- [ ] an audit renders for a simulated project with the "simulated data" label, and for
      a Stripe-fixture project with real-amount formulas
- [ ] a test scans the audit HTML: every money figure has a formula next to it
- [ ] `pnpm screens` includes the audit page, and its masking scan passes for a free
      project
- [ ] the builder prompt contains the canonical event names, our host, and no secret
      literal (the M12 check)

---

## M17 · The operator console

**Rule 3.** Estimate: 5–6 days.

**Why now.** One person cannot serve 20 clients by logging in as each of them. The
operator needs every client on one screen and an honest count of the hours spent.

**Design decisions, with reasons**

- **The client owns the project; the operator is a member.** The client owns their
  data, and must be able to remove us at any time. This is also the cleanest privacy
  position. It reuses the free-audit claim flow: the operator starts a project for the
  prospect's email, the prospect claims it and becomes owner, and the operator stays as
  a member. (The unclaimed-project expiry needs to be longer for operator-started
  projects.)
- **A new `managed` plan row** (name is a founder decision): every feature on —
  `reveal_identity`, `why_signals`, `suggested_actions`, `full_timeline`,
  `cohort_table` — 13-month retention, instant alerts. Billing stays manual (M21), so
  the plan row only switches features.
- **What a member may do:** read everything, write recommendations, mark changes. A
  member cannot delete the project, rotate keys or remove the owner. Every member
  action goes to `audit_log`.

**Build**

1. **Invite by email**, using the existing magic-link login, into `project_members`.
2. **Portfolio page**: every project you belong to, with money at stake this month,
   open recommendations, last report sent, tracking-health status, and hours used
   against the cap.
3. **Hours log**: minutes per project per month, entered by the operator. It enforces
   the hours cap and gives real data for pricing later.
4. **Operator alerts**: the operator's Slack installed on each client project through
   the existing `integration_installs`.

**Exit checks**

- [ ] a scoping test proves a member sees only the projects they belong to (the same
      style as `packages/db/src/__tests__/scoping.test.ts`)
- [ ] when the owner removes the operator, access ends on the next request, and the
      removal is in the audit log
- [ ] the portfolio shows identities for `managed` projects and masked tags for free
      ones (`pnpm screens` scan)
- [ ] every operator write appears in `audit_log`

---

## M18 · Recommendations and proof

**Rules 3 and 4.** Estimate: 5–7 days.

**Why now.** This is the product the client is paying for: from cause, to the change,
to the measured effect. Everything before it collects evidence; this turns evidence
into money.

**Build**

1. **A `recommendations` table**: the cause (a leak type, a tracking finding or a
   free-text cause); an evidence snapshot (counts, money and the formula, frozen when
   written); what to change and why; the kind of deliverable (copy, pricing, flow,
   code snippet, builder prompt); and a status that moves
   `proposed → approved → shipped → measured`, or `dropped`.
2. **Shipping a recommendation marks a change.** It writes a row in the existing
   `changes` table, which freezes thresholds, so the Changes comparison produces the
   before-and-after with its existing honesty rules. A recommendation cannot reach
   `measured` without a frozen result.
3. **A fix library in code** (rule 11): one template per leak type to start, each
   saying what to change, how it will be measured, and how long until there is a
   signal. For example:
   - `pricing-quick-exit` → pricing page clarity
   - `last-moment-drop` → checkout friction and payment methods
   - `trial-ended-unpaid` → trial-end reminder and card at trial start
   - `limit-reached-no-upgrade` → an upgrade prompt before the limit, not after
   - `high-intent-quiet` → **the founder** writes to these people, never us
     The operator edits every template per client before the client sees it.
4. **The client's view.** The `suggested_actions` entitlement finally gets its UI: the
   client sees recommendations and approves them.
5. **Optional AI drafting** through the same injected model function and scrubber M5
   uses. It drafts, the operator edits, and the client approves. It is built last in
   the milestone and can be cut.

**Why "never us" in item 3:** the site and product promise that Dripmetric does not
message the founder's users (`docs/decisions.md`, 18 Nov). The service keeps that
promise. We tell the founder whom to contact and why; the founder does it.

**Exit checks**

- [ ] a recommendation cannot be marked `measured` without a frozen Changes result
- [ ] the Changes result says "too early to tell" under the existing volume thresholds
      (the M10 tests, reused)
- [ ] if AI drafting is built, the scrub test shows no email, id or token reaches the
      model prompt (the M5 test, reused)
- [ ] `deleteUser` removes person-level evidence from recommendations (the M11 schema
      check catches the new table)

---

## M19 · The monthly client report

**Rules 3 and 4.** Estimate: 4–5 days.

**Why now.** The report is what a client reads each month to decide whether to keep
paying. It has to lead with effects, because effects are what they bought.

**The report, in order**

1. **Money:** paid in, lost, still at stake, by cause, in real amounts.
2. **What we changed and what happened:** each shipped recommendation with its Changes
   result, including "too early to tell".
3. **The money ledger:** payments that arrived after we flagged a leak for the same
   person or account, in real amounts. It is labelled "after we flagged it", never
   "because of us", because the data shows timing, not cause.
4. **Next month's focus:** the top open causes.
5. **Data health:** what is missing or unlinked.

**Build.** It reuses the weekly report machinery: `report_runs` idempotency,
local-time scheduling, Resend. The flow is draft → operator review → send, plus a share
link.

**Exit checks**

- [ ] a seeded month produces the report with correct sums (fixture test)
- [ ] the ledger never credits a payment to a leak about a different person or account
- [ ] the report is sent once per month per project, however often the sweep runs
- [ ] free projects' reports contain no identities (masking scan); simulated projects
      carry the label

---

## After the first five paying clients

These wait for real demand. Each starts only when a paying client needs it.

- **M20 · A second provider.** Paddle first, then Dodo or Polar, by client demand. The
  same adapter shape as M15. Paddle shares less detail about why a payment failed, so
  reports must say "Paddle does not share the reason" rather than guessing. A Stripe App
  listing is also considered here, as a way for new clients to find us.
- **M21 · Billing Dripmetric itself.** Until about ten clients, invoices and payment
  links are faster than code. The provider is a founder decision with a known cause
  behind it: Stripe accepts new Indian businesses by invite only. Indian GST on services
  exported to foreign clients is a matter for an accountant.
- **M22 · Templates become product.** A fix that worked for three or more clients
  becomes an automatic suggestion in the self-serve level, including a ready prompt for
  the founder's AI builder. This is where the service turns into the product.

---

## What we will not build, and why

| Not building                               | Why                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| Retries, dunning, checkout-recovery emails | Crowded, and the payment providers do it themselves                        |
| Messages to the client's users             | Breaks a promise already on the site; the founder contacts their own users |
| Client Slack or Discord installs           | The operator gets alerts; clients get the monthly report                   |
| Self-serve billing before ten clients      | Invoices are faster until then                                             |
| Currency conversion                        | Money stays minor units plus currency; reports group by currency           |
| New event names                            | Every provider fact maps onto the settled catalog (decision 16)            |
| A second provider before a client needs it | Rule 4: build for the third repeat, not the first guess                    |
| MRR charts                                 | Free elsewhere (Stripe, ChartMogul, every provider's dashboard)            |

---

## Timeline

Estimates for one developer working with AI help. Outreach runs from week 1.

| Week | Build                | What the operator can sell                               |
| ---- | -------------------- | -------------------------------------------------------- |
| 1    | M14 Go live          | Calls with the simulated demo audit (labelled simulated) |
| 2    | M15 Stripe           | "Connect read-only Stripe next week for a free audit"    |
| 3    | M16 The audit        | First real audits                                        |
| 4    | M17 Operator console | First paying clients onboarded as members                |
| 5    | M18 Recommendations  | First fixes shipped and measured                         |
| 6    | M19 Monthly report   | First monthly reports to paying clients                  |

From week 3, client work competes with build time. The plan assumes about 40% of the
founder's week goes to audits and clients from then on.

## Capacity and money

- **Hours:** 15–20 clients × at most 3 hours a month = 45–60 hours a month.
- **Revenue:** 10–20 clients × $249–499 = about $2,500–10,000 a month.
- **Running cost** (`docs/cost.md`, list prices from 29 October): Vercel $20, Supabase
  Pro $25, Resend $0–20, shadow copy $5–25, AI pennies. About $50–90 a month.

## Risks

| Cause                                      | Effect                               | What we do                                                                                                |
| ------------------------------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Clients are wary of giving a payment key   | Audits stall at setup                | A restricted read-only key they create and revoke; we publish exactly what we read; every pull is audited |
| No `client_reference_id` on their checkout | Payments are not linked to people    | Money still counts in totals; the setup kit adds the line; the audit shows the unlinked share             |
| The operator's hours overrun               | The service stops scaling before $5k | Hours cap on the portfolio; a template after the third repeat                                             |
| We claim credit the data cannot support    | Clients stop trusting the report     | Changes thresholds; the ledger says "after", not "because"                                                |
| A backfill treats the burst as the rate    | Throttled imports and gaps           | The backfill paces itself under the measured refill rate                                                  |
| More sensitive data, more ways to leak it  | A breach ends the business           | RLS, encrypted keys, audit log, a DPA, and deletion on offboarding                                        |
| The repositories are public                | The playbook and rules are visible   | The value is the service, not the rules; making them private is a founder decision (flagged 21 Nov)       |

## Decisions needed from the founder before M14 starts

These are product calls under rule 6. Everything else above is an engineering default,
which will be logged in `docs/decisions.md` as it is made.

1. **Backups:** Supabase Pro (about $25 a month) or the shadow copy on a small VM ($5–25)?
2. **Service prices and the guarantee terms.** Proposed: $249 up to $10k MRR, $499 up to
   $50k; "leaks worth three times our fee in 30 days, or you don't pay."
3. **The service's name**, used for the plan row and on the site.
4. **Project ownership:** the client owns and the operator is a member (recommended).
5. **Hours cap per client** (proposed: 3 hours a month).
6. **Repositories:** make them private before the first client, or keep them public?
7. **How Dripmetric gets paid** until M21: which invoice or payment-link provider.
8. **Legal:** when the lawyer reviews the terms, privacy policy and DPA. M14 cannot
   finish without them.

How progress is tracked: each milestone gets its section in `docs/progress.md` with its
exit checks, one milestone at a time, stopping after each to report (`CLAUDE.md` rule 1).
