# What only you can do

Everything else in `docs/build-plan.md` is built, tested and committed by the build loop.
This file is the part that needs **your** accounts, money, signature or judgement. It is
kept in the order you should do it, and it says why each step is yours.

Status of the build loop: see `docs/progress.md`. Each milestone adds to this file when
it creates something you have to switch on.

---

## 1. Decide (an hour, no money)

These are product calls (CLAUDE.md rule 6). The build did not wait for them: each has a
default, named here, so you only act if you disagree.

| #   | Decision                           | Default the build uses                                                                                   | Where to change it                                     |
| --- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 1   | Backups: Supabase Pro or shadow VM | None chosen: the code supports both and **refuses live projects until you choose** (`BACKUPS_CONFIRMED`) | your hosting, then the env var                         |
| 2   | Service prices and guarantee       | Plan row `managed` stored at $249.00/month as a reference only. Nothing charges anyone.                  | migration seed `managed` row; your invoices            |
| 3   | The service's name                 | Internal code `managed`, shown as "Managed"                                                              | the plan row's `name`                                  |
| 4   | Who owns a client project          | The client is owner; you are a member they can remove at any time                                        | already built that way (M17)                           |
| 5   | Hours cap per client               | 180 minutes a month, shown as a warning on your portfolio page, never a block                            | `MANAGED_HOURS_CAP_MINUTES` constant (M17)             |
| 6   | Make the repositories private      | Not done: only you can                                                                                   | GitHub settings of both repositories                   |
| 7   | How clients pay you until M21      | Manual invoices or payment links; no billing code                                                        | your invoicing tool                                    |
| 8   | Legal review                       | Placeholders stay marked as placeholders                                                                 | a lawyer; see section 3                                |
| 9   | Unpaid trials nobody used          | Counted as people, **not** as money at risk (`docs/real-world-check.md` §4)                              | `trialsLine` in `packages/engine/src/audit/money.ts`   |
| 10  | Signing in accepts an invitation   | No separate "accept" click; the email names who sent it (`docs/security.md` §6)                          | `acceptPendingInvites` in `packages/db/src/members.ts` |

**Why the repositories matter now (#6).** Both are public. Before M15 that exposed rules
and thresholds. From M15 the code also describes exactly how client payment data is read
and stored. Nothing secret is in the code (CI's `check:fixtures` refuses key-shaped
strings), but a private repository removes a map an attacker would otherwise have for
free.

## 2. Accounts and switches (a day, about $50–90 a month)

The full steps, every variable and the reasons are in `docs/publishing.md`. In short:

1. **Database:** Supabase project; migrations; passwords for `dripmetric_app` and
   `dripmetric_site`; the CA certificate; Data API off. Then backups by decision 1, and
   only then `BACKUPS_CONFIRMED=true`.
2. **Web app:** Vercel, root `apps/web`, domain `app.dripmetric.com`, same region as the
   database.
3. **Worker:** an always-on host (Railway, Fly, Render or a small VM). The container in
   `docker/worker.Dockerfile` (M14) is what to run.
4. **Email:** Resend with a verified domain. Start DNS verification first; it is the slow
   step.
5. **Secrets you generate and keep a second copy of, outside Vercel:**
   - `AUTH_SECRET`: `openssl rand -base64 48`
   - `ENCRYPTION_KEYS`: `echo "k1:$(openssl rand -base64 32)"`. **Losing it makes every
     stored client key and email unreadable, by design.**
6. **npm:** publish `dripmetric@3.0.0` (the version is already bumped in M14) and
   deprecate the v1 line. `docs/publishing.md` Step 1 explains the provenance setting.
7. **Your Slack:** one Slack app for **your own** workspace, so client alerts reach you.
   Clients do not need chat installs in this model.
8. **Error reporting (recommended):** Sentry, attached in three lines
   (`docs/publishing.md` Step 5).

## 3. Legal (needs a lawyer; blocks real client data)

You will hold other businesses' customers' data. Before the first client connects
anything real:

- **Terms of service** and **privacy policy** for Dripmetric. The current pages say they
  are placeholders, on purpose.
- **A data processing agreement (DPA)** that clients sign, naming you as processor.
- **A list of sub-processors** to put in the DPA. From the code as built: Supabase
  (database), Vercel (web app), your worker host, Resend (email), Anthropic (only if
  `ANTHROPIC_API_KEY` is set; the M5 scrubber keeps personal data out of prompts), and
  Slack (alerts to you).
- **What we read from a client's Stripe**, for the DPA's schedule: listed in
  `docs/security.md` §4. Read-only, revocable by the client.

## 4. Per client: the service runbook

What you do for each client once M15–M19 are live. Everything not listed here is done by
the product.

1. **Start a client** from `/portfolio`: their product's name and their email. You
   become the owner while you set it up; they get an email, and on their first sign-in
   the project becomes theirs and you become a member they can remove.
2. **Ask them for a Stripe restricted key.** The exact permissions to tick are printed
   on the connect screen and in `docs/security.md`: all **read**, nothing **write**. They
   can revoke it in Stripe at any time, and the connection stops on the next poll.
3. **Install:** send the generated snippet, or the prompt for their AI app builder. Add
   `client_reference_id` to their Stripe Checkout (one line, generated for them). Without
   it, payments count in totals but cannot be tied to a person.
4. **Wait for "ready for audit"** on the project (usually one week of events).
5. **The call:** open the audit page, print or share it.
6. **Once they pay:** `pnpm project:plan <their project's public id> managed`, from a
   machine with `ADMIN_DATABASE_URL` set. Log your time on the project's People page.
7. **Each month:** write or edit recommendations, mark what shipped, then open the
   project's **Monthly report**. The worker drafts last month's report on its own each
   night once the month is over in the client's time zone; it never sends anything.
   Read it, add a note in your own words (it is shown first, and never on the share
   link), and press **Send it**. It goes to the project's owners once and is frozen
   after. The email carries a read-only link the client can forward to a cofounder or
   investor for 90 days; turn it off on the same page at any time. Drafts waiting for
   you are listed on `/portfolio`.
8. **How to talk about results (read before the first sales call).** At the $10k tier a
   fix's before-and-after often says "too few to tell" or "no difference chance cannot
   explain" — the client simply has too few payments a month for a fair test
   (`docs/real-world-check.md` §3). That is not "it did not work". Lead with money: what
   was paid in, what was lost by cause, what arrived after we flagged it. Present a
   verdict when it is large enough to see. Never promise a verdict within a month.
9. **Offboarding:** the client removes you on their People page. Deleting a whole
   project is not built yet (projects are only hidden), so do not promise it; deleting
   one of the client's customers does remove every row about that person (M11).
10. **Invitations:** a mistyped address can be cancelled on the People page. Handing a
    project over cancels every other open invitation, yours included — after the
    handover, the client invites anyone else. A project sends at most 20 invitations a
    day, and you can start at most 10 clients a day.

## 5. Security only you can do

From `docs/security.md` §7, in order:

1. Make both repositories private (decision 6).
2. Keep `ENCRYPTION_KEYS` and `AUTH_SECRET` in a password manager, outside Vercel.
3. Turn on two-factor sign-in on GitHub, Vercel, Supabase, Resend, Stripe and your
   domain registrar: any one of them is a way into every client.
4. Put the Stripe permission list (`docs/security.md` §4) and the sub-processors (§3
   above) in the DPA.
5. Re-run the security review before any change to sign-in, membership, Stripe or a
   public page.

## 6. What this environment could not test, and how you test it

| Not tested here           | Why                                        | How to test it yourself                                                                           |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| A real Stripe account     | No credentials in this repository, by rule | Create a Stripe **test-mode** restricted key on your own account and connect it to a test project |
| Real email delivery       | Resend needs your verified domain          | `docs/publishing.md` Step 6: receive a magic link                                                 |
| Real Slack posting        | Needs your Slack app                       | Install it on a test project and trigger the dev preview alert                                    |
| Supabase TLS and poolers  | Needs your project                         | `pnpm db:migrate` against it with `DATABASE_CA_CERT` set; the CLI refuses plaintext               |
| Restore from real backups | Needs production                           | `node scripts/drill.mjs restore` once, logged in `docs/runbook.md`                                |

Stripe itself **was** tested against its own API definition: the connector's requests and
the shapes it reads are checked against Stripe's published OpenAPI specification and
Stripe's official mock server (`stripe/stripe-mock`) running in a container. See
`docs/real-world-check.md`.
