# Real-world check: does what we built hold up outside the test suite?

The tests prove the code does what it says. This file asks a different question: when
a real client connects a real Stripe account, at a real client's size, do the numbers
and verdicts still mean something? Each section says what was checked, against what,
and what changed because of it.

Two changes to the product came out of this check (§3 and §4). Both are built and
tested.

---

## 1. Stripe: checked against Stripe's own definition of its API

No real Stripe account was used: this repository holds no credentials, by rule. What
was used instead is stronger than a hand-written fake, and weaker than a real account.

| Check                                                                                                                        | How                                                                                                                    | Result                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Every request the sync sends is one Stripe accepts                                                                           | `stripe/stripe-mock`, Stripe's official mock, which validates against Stripe's OpenAPI definition, in Docker and in CI | Accepted; a full import and a poll complete (`stripe-contract.test.ts`) |
| The mock really rejects bad requests, so "accepted" means something                                                          | A deliberately wrong parameter                                                                                         | Rejected                                                                |
| Both of Stripe's invoice shapes are read: before and after the 2025 change that moved the subscription onto `invoice.parent` | Fixtures in each shape                                                                                                 | Same events either way (`stripe-map.test.ts`, 19 tests)                 |
| Payments read from Stripe tell the same story as the founder's own events                                                    | The same 80 simulated people over 54 days, loaded both ways                                                            | The same 89 billing events, the same people, the same leaks             |
| A revoked key, a missing permission, rate limiting, a network failure                                                        | Simulated responses                                                                                                    | Each recorded in our words; the key never appears                       |

**What this cannot show, and you should check once on your own account**
(`docs/setup.md`, steps 13–14): Stripe's test mode with a restricted key you create;
a payment made through Stripe Checkout with `client_reference_id` set, then seeing it
tied to the right person; and a card that fails (Stripe's test card `4000 0000 0000 0341`
attaches and then fails on the first charge).

## 2. How big is a real client? The yardstick for everything below

The service's first price tier is "up to $10k a month in revenue". Its numbers:

| Assumption                                   | Value used                                          | Source                                                                                                                                                                                                                                 |
| -------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Revenue                                      | $10,000 a month                                     | the tier's ceiling                                                                                                                                                                                                                     |
| Average price                                | $40 a month → **250 customers**                     | typical self-serve SaaS; at $20 it is 500, at $100 it is 100                                                                                                                                                                           |
| Renewals that fail on the first try          | 5–10% a month → **12–25**                           | vendors put a strong payment success rate at 97–99% and below 93% as leakage ([Cashfree](https://www.cashfree.com/blog/saas-payment-kpis/))                                                                                            |
| Of those, recovered by retries and reminders | 40–60%                                              | [Recurly's retention benchmarks](https://recurly.com/research/subscriber-retention-benchmarks)                                                                                                                                         |
| Share of all churn that is failed payments   | about 22% of SaaS churn                             | [Churnkey](https://churnkey.co/blog/involuntary-churn-benchmarks), [Stripe](https://stripe.com/lp/churn-benchmarks)                                                                                                                    |
| Trials that convert, no card up front        | about 5–25%                                         | 18% ([First Page Sage via Userpilot](https://userpilot.com/blog/saas-growth-metrics-2021/)), ~25% ([Baremetrics](https://baremetrics.com/blog/trial-conversion-rate-metrics-explained)), 4–6% median (ChartMogul, same Userpilot page) |
| Trials that convert, card up front           | about 25–60%                                        | same sources                                                                                                                                                                                                                           |
| Checkouts started and not finished           | 50–90% in e-commerce; no reliable SaaS figure found | [Stripe](https://stripe.com/resources/more/checkout-abandonment-rate)                                                                                                                                                                  |
| Trials started a month                       | 70–150                                              | enough to replace about 5% monthly churn at 18% conversion, plus growth                                                                                                                                                                |

These benchmarks are mostly from billing vendors who sell the fix, and they disagree
with each other. They are used here for orders of magnitude, never as a client's
number: every number a client sees is counted from their own data.

## 3. Found: most fixes at this size would never have been judged

**What was built (M18):** a fix is judged by comparing a window before it went live
with one after — 14 to 45 days each side, depending on the cause — and needs at least
20 people on each side for a fair comparison. With fewer, the verdict is "too few to
tell", and the verdict is frozen.

**What a real client has:** 12–25 failed renewals a month means 9–18 in a 21-day
window. Declined first payments are a handful a month. So at the $10k tier, the fixes
that matter most — failed renewals and declines — would have been frozen as "too few
to tell" after the first window, every time. The client would pay for changes that are
never judged.

**What changed:** when a window holds too few, the comparison now waits and widens —
twice the window, then four times, never past 90 days each side — and only freezes
"too few to tell" at the widest. The recommendations page and the monthly report say
"too few so far, judged again from <date>" in the meantime.
(`CAUSE_MEASURE_WIDENINGS` in `packages/engine/src/recommendations/measure.ts`; tests
in `recommendations.test.ts` and `cause-measure.test.ts`.)

**What a verdict can and cannot show at this size**, at 95% confidence:

| Cause                      | People each side at $10k/month                    | Smallest change the test can see                                      |
| -------------------------- | ------------------------------------------------- | --------------------------------------------------------------------- |
| Failed renewals recovered  | 9–18 (21 days) → 35–70 (84 days)                  | 40% → 60% recovered, at the widest window, larger clients in the tier |
| Trials that end in payment | 50–105 (21 days)                                  | 18% → 30% at about 100 a side; 18% → 25% reads "no difference"        |
| Checkouts finished         | 14–28 (14 days) → 55–110 (56 days)                | large changes only                                                    |
| Declined buyers who pay    | usually fewer than 20 even at 56 days             | usually none: "too few to tell"                                       |
| Cancellations              | ~250 customers, but 5% → 3.5% is too small to see | usually none: "no difference"                                         |

**What this means for the service (for you, not the code):** "No difference chance
cannot explain" is not "it did not work". At the $10k tier, lead each monthly report
with money — what was paid in, what was lost by cause, what arrived after we flagged it
— and treat a fix's verdict as a bonus when it is large enough to see. At the $50k tier
there are five times as many people and most of these become measurable. The monthly
report led with money (M19). The recommendations and the monthly report were removed
with the operator layer on 2026-12-10; the lesson stands for any before-and-after a
small product is shown.

## 4. Found: the audit's biggest line would have been mostly air

**What was built (M16):** every trial that ended unpaid was counted at the list price
as "money at risk".

**What a real client has:** 75–95% of no-card trials end unpaid, and most of those
people never used the product. At 100 trials a month and $40, that is about $3,000–
$3,800 a month "at risk" on a $10,000 business — the largest line on the audit, and
one a founder who knows their trials are mostly tyre-kickers would not believe. One
unbelievable number on the sales call costs the credibility of all the others.

**What changed:** a trial counts as money at risk only when the person used the product
before it ended (the founder's activation event or core action). The others are named
in the formula — "7 more trials ended without the product being used, not counted as
money" — so nothing is hidden: it is an activation problem, and the fix library already
says to fix that step first. A project that sends no activation or core-action event
keeps the old count, because then nothing can be told apart, and an over-count with its
formula beside it is more honest than a missing line.

On the simulated client in `pnpm screens` (`docs/screens/14-money-audit.png`): of 133
trials that ended unpaid in 90 days, 55 people had used the product. Money lost or at
risk went from $3,933 to $2,451 over 90 days, and from $627 to $266 over 30 days, with
the 78 unused trials still named in the formula. The line is now called "People
who used their trial and did not pay". (`trialsLine` in
`packages/engine/src/audit/money.ts`; `TrialFact` in
`packages/ingest/src/audit/money-facts.ts`; test in `money-audit.test.ts`.)

## 5. Where the defaults already matched the world

| Default in the code                                                                 | The world                                                                                                                                               | Verdict                                                                      |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A failed renewal is "recovered" if paid within 14 days                              | about 90% of recovered payments are recovered within the first 10 days ([Orb](https://www.withorb.com/blog/dunning-failed-payment-recovery-statistics)) | Holds: 14 days catches nearly all real recoveries                            |
| Failed renewals are the first audit line and the first fix in the library           | about 22% of SaaS churn is failed payments (Churnkey), and it is the most fixable kind                                                                  | Holds                                                                        |
| The fix for failed renewals is Stripe's own Smart Retries and card updater first    | Recovery benchmarks of 40–60% are mostly from retries alone                                                                                             | Holds: the cheapest fix first, already in the client's Stripe                |
| Abandoned checkout means no payment within 2 hours (brief §8.3)                     | No reliable SaaS benchmark; e-commerce abandonment is 50–90%                                                                                            | Kept; the audit shows the count, so a client can judge it                    |
| "Not yet a pattern" under 5 people; a verdict needs 20 each side                    | Standard minimums for a share and a two-proportion test                                                                                                 | Kept; §3 is how the product lives with them at small sizes                   |
| Payments are joined to a person by the id the client's app sends to Stripe Checkout | Stripe's documented `client_reference_id`                                                                                                               | Holds; payments without it still count in totals and are flagged as unlinked |

## 6. What could not be checked here

- **A real client's data.** The first real audit is the real test. Read it line by
  line with the client; the formula is beside every number for exactly that.
- **Real email delivery, Slack, Supabase and backups** — your accounts
  (`docs/setup.md`, steps 13–14).
- **Load at many clients.** The ingest load test (M13, `docs/load-test.json`) covers
  events; the Stripe poll is one request per client every five minutes, far under
  Stripe's read limits, but has not been run against twenty real accounts.
