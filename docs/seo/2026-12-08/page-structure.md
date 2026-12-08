# Home page structure for the done-for-you audit — 8 Dec 2026

Status: **implemented locally** on `claude/zen-turing-75bbiq`; not released. Owner: `seo`
router, with `seo-research`, `seo-page`, `seo-content`, `seo-aeo`, `seo-geo`, `seo-schema`,
`seo-architecture`, `seo-sitemap` and `seo-technical`. Work index: [index.md](index.md).

## Decision this supports

Dripmetric's home page changes job: from selling a self-serve revenue-leak detector to
selling a done-for-you revenue-leak audit for self-serve SaaS on Stripe (read-only Stripe
key, one approved change per leak each month, a monthly report read by a person). This
document fixes, before launch, what each element of the page is for in search, answer
engines and generative engines, so the structure is right from the first crawl.

## Evidence and limits

- The founder's landing-page guide (8 Dec 2026, uploaded PDF) and the service plan
  (`docs/build-plan.md` and `docs/security.md`, merged to `main` in PR #13), checked
  against the service code (M15–M19) after merging `main` on 8 Dec.
- The 22 Nov 2026 SEO work on `claude/admiring-keller-lw1ixo` (`docs/seo/2026-11-22/`):
  keyword families H1–H6 and N1–N6, AI-search captures, schema review.
- Three result-set observations from a web search tool on 8 Dec 2026, US English, engine
  not disclosed (listed under "New query families"). They show who answers a family today,
  not rankings.
- Each outside figure on the page was opened at its source on 8 Dec 2026 (see
  `apps/site/src/content/site.ts`, `RESEARCH` and `HERO_SOURCE`).
- **Missing:** Search Console, Bing Webmaster Tools, keyword volumes and any engine answer
  capture after the rewrite. Demand is inferred, not measured. Nothing here promises a
  ranking, a citation or an AI mention.

## Query-to-page ownership

The 22 Nov ownership stands; the rewrite changes what `/` owns and adds `/security`.

| Family                         | Example queries                                                                | Owner                                                  | Change on 8 Dec                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Brand (N1)                     | dripmetric, what is Dripmetric                                                 | `/`                                                    | Definition sentence rewritten for the service; FAQ "What is Dripmetric?" answers it word for word                                                 |
| Category, service (new, S1)    | SaaS revenue leak audit, Stripe revenue audit, done-for-you SaaS revenue audit | `/`                                                    | Title, description, H1 context and Service JSON-LD now name the audit                                                                             |
| Failed payments (N5, promoted) | involuntary churn, failed payments share of SaaS churn                         | `/` (hero, sourced) and `/leaks#research` (supporting) | The hero is the 22% figure, sourced; `/leaks` now cites the same Churnkey source instead of a Recurly figure that does not state a share of churn |
| Category, tool (N3)            | revenue leak detection for SaaS                                                | `/leaks`                                               | Unchanged owner; `/` links it from the problem section                                                                                            |
| Stripe safety (new, S2)        | is it safe to give a restricted Stripe key, what read-only Stripe permissions  | `/security` (new)                                      | The eight permissions, what is never stored, revoke, ownership                                                                                    |
| Head-to-head (N2)              | Dripmetric vs PostHog                                                          | `/compare/posthog`                                     | Dripmetric's column rewritten for the service; PostHog facts unchanged and dated                                                                  |
| Benchmarks (H1)                | trial-to-paid conversion rate                                                  | `/guides/trial-to-paid-conversion`                     | Unchanged                                                                                                                                         |
| Score concept (H2)             | PQL score                                                                      | `/buying-intent`                                       | Unchanged                                                                                                                                         |
| Setup (N6)                     | how to set up Dripmetric                                                       | `/docs`                                                | §5 now says Stripe is read with a read-only key; other providers send events                                                                      |

Leadership track kept: H1–H6 from 22 Nov stay required. The service positioning adds
**S1** to the nearer-term track (few pages answer it, all of them freelance gigs) and
promotes **N5** towards leadership (high demand, dominated by billing vendors).

### New query families, observed 8 Dec 2026

| Query                                                              | What answered it                                                                                                                                                          | Reading                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| SaaS revenue leak audit Stripe done for you service                | Upwork gigs (Stripe subscription and payment-failure audits), an Indie Hackers post and product page (Reecova), a Contra listing, Stripe's own "What is revenue leakage?" | The audit intent exists and is served by freelancers, not products. A product page that names the audit plainly has room         |
| involuntary churn failed payments percentage of SaaS churn         | Chargebee and Paddle glossaries, Churnkey's benchmarks, dev.to and Indie Hackers posts                                                                                    | Glossaries own the definition; the share-of-churn figure traces to Churnkey. The home page cites the primary page, not the posts |
| how to find where my SaaS loses revenue between signup and payment | Stripe's SaaS analytics resource, Monetizely, PayPro Global's funnel-audit checklist, dev.to, Lean Analytics                                                              | Founder-language question with no single owner; `/` answers it in its lede and problem section, `/leaks` in depth                |

### Cannibalisation check

`/` owns the brand, the service and the failed-payment hook; `/leaks` owns the definition
of a leak and the nine kinds; `/security` owns Stripe access. The home page links each
one instead of repeating it. No two pages share a primary family.

### Declined

- "Revenue recovery" and "dunning" families: the page may not say "we recover" or promise
  a percentage (the guide, "Claims we can and cannot make"), and those families expect
  both.
- "Revenue leakage" in the billing-reconciliation sense (H4): unchanged, disambiguation
  only on `/leaks`.
- Keyword density or word-count targets: not used. The page is held to the site's own
  budget (8 sections, 1,400 words in `<main>`); it is 1,110 words.

## Search-result presentation

| Element                      | Value                                                                                                                                                          | Why                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `<title>` (55 chars)         | Dripmetric — Free revenue-leak audit for SaaS on Stripe                                                                                                        | Brand first for N1; names the offer (audit), who it is for (SaaS) and the requirement (Stripe) for S1 |
| Meta description (158 chars) | Failed cards are 22% of SaaS churn. Dripmetric reads your Stripe, read-only, and your product events, prices every leak and works with you monthly to stop it. | Opens with the sourced hook, answers the safety objection, says what is done and how often            |
| Share title (Open Graph)     | 22% of SaaS churn isn’t customers leaving. It’s cards failing.                                                                                                 | The H1, for social cards where the brand is already shown                                             |
| Canonical                    | `https://dripmetric.com/`                                                                                                                                      | Unchanged                                                                                             |
| Favicon and icons            | Redrawn in the new palette (ink field, paper bars, red drop)                                                                                                   | Same mark, so the site identity in results does not change shape                                      |

## Heading outline (one H1, eight sections)

1. **H1** 22% of SaaS churn isn’t customers leaving. It’s cards failing. — source link
   directly under it (Churnkey, using Stripe’s data, 2025). The lede carries the brand,
   what it reads, what it finds and that the work is done with the founder.
2. **H2** The money you lose, you mostly never see leave. — three stages, each a figure
   with its published basis and a link to its source.
3. **H2** Three steps. Only the first one needs you. — Day one, Week one, Every month,
   with a simulated audit labelled as simulated twice.
4. **H2** What you get each month.
5. **H2** Your data, your Stripe, your customers. — links `/security`.
6. **H2** Built for self-serve SaaS on Stripe. — who it is and is not for.
7. **H2** Questions founders ask first. — eight questions, each an `<h3>`.
8. **H2** See what last month cost you. — the waitlist form, the only form on the page.

The story order follows the founder's request: the most expensive pain with an
authoritative source, then the solution step by step, then the waitlist. No section has
a decorative label above its heading.

## Entity definition

One sentence, the same everywhere (`DEFINITION` and `DEFINITION_MORE` in
`apps/site/src/content/site.ts`): the FAQ, the footer, the Service JSON-LD, `llms.txt`
and the About page.

> Dripmetric is a done-for-you revenue-leak audit for self-serve SaaS. It reads your
> product’s events and your Stripe account, read-only, finds where likely buyers and
> payments slip away between a first visit and a renewal, puts a number on each leak, and
> works with you every month to stop it.

Generative engines describe a product the way its sources most consistently describe it.
The old wording ("revenue-leak detector … needs no billing integration") was removed from
every page, the JSON-LD, the web manifest and `llms.txt`; the old npm README remains an
outside conflict (22 Nov action A6, founder-owned).

## Question map

Each answer starts with the answer, then one reason, and names the product, so it can be
lifted alone. The home FAQ (`apps/site/src/components/home/faq.tsx`) is the source for the
HTML, the FAQPage JSON-LD and `index.md`.

| Question                                                                | Where answered                        | Source of the answer                                                     |
| ----------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------ |
| What is Dripmetric?                                                     | `/` FAQ, `/about`                     | Entity definition                                                        |
| What do I have to do?                                                   | `/` FAQ                               | The guide, FAQ (Home)                                                    |
| Can you move money or change my Stripe?                                 | `/` FAQ, `/security` FAQ              | The guide; `docs/security.md` §3                                         |
| Do you email my customers?                                              | `/` FAQ, `/leaks` FAQ                 | The guide (fixes the old answer that said alerts go to Slack or Discord) |
| How soon will I see something?                                          | `/` FAQ                               | The guide; M15 backfill, M16 audit                                       |
| I don’t use Stripe. Can you still help?                                 | `/` FAQ, `/security` FAQ, `/docs` FAQ | The guide (fixes the old "never connects to a billing provider")         |
| How is this different from PostHog or Mixpanel?                         | `/` FAQ, `/compare/posthog`           | The guide                                                                |
| How much does Dripmetric cost?                                          | `/` FAQ, `/about`                     | Founder's call: audit and free level free; prices at launch, no amounts  |
| Who owns the data? Is my data safe? What happens when I revoke the key? | `/security` FAQ                       | The guide's trust table; `docs/security.md` §3–4                         |

Not answered anywhere yet, by design: "Will you promise a result?" and "What do you need
from me each month?" belong to the pricing page that launches with prices.

## Schema plan

| Node                     | Pages                                                           | Notes                                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization             | all                                                             | Description and `knowsAbout` rewritten for the service (failed payments and involuntary churn added). No `sameAs` until owned profiles exist                         |
| WebSite                  | all                                                             | Unchanged                                                                                                                                                            |
| WebPage                  | `/`                                                             | `about` now points at the Service and the SoftwareApplication                                                                                                        |
| Service (new)            | `/`                                                             | `serviceType` "Revenue-leak audit for self-serve SaaS", provider Organization, BusinessAudience. **No Offer**: the guide allows Offer only on the day prices go live |
| SoftwareApplication      | all                                                             | Kept for the free level; description rewritten (read-only Stripe, never messages users, cannot move money). No ratings: none exist                                   |
| FAQPage                  | `/`, and any page with a `{#faq}` section (now `/security` too) | Built from the visible Q&A only                                                                                                                                      |
| WebPage + BreadcrumbList | `/security`                                                     | `schemaType: 'WebPage'` in `src/content/pages.ts`                                                                                                                    |
| Person                   | none                                                            | The site names the product, never its maker (enforced by `pnpm site:check`)                                                                                          |

## Markdown and llms profile

- Every published page keeps its Markdown copy at `<path>.md`, generated by
  `pnpm site:markdown` from `content/inventory.json`. `/security` is added as
  `security.md` under the `policies` topic.
- `content/index.body.md` was rewritten to match the new home page section by section,
  including the simulated audit as a table marked simulated.
- `llms.txt` opens with the new inventory summary; `sitemap.xml` takes `lastmod` from the
  `updated_at` of each changed page (2026-12-08).
- Crawlers: all allowed, unchanged (the guide). No analytics script was added.

## Internal links from `/`

`/leaks` (problem section, "Where revenue leaks, stage by stage"), `/security` (trust
section, header and footer), `/compare/posthog` (FAQ), `/privacy` (form note). The header
nav is Where revenue leaks, Security, Guides, Compare.

## Accessibility and contrast (checked on 8 Dec 2026)

WCAG 2.1 AA contrast for every text pair in both themes, computed from the tokens in
`apps/site/src/app/globals.css`: body text 17.23:1, secondary 7.80:1, muted 5.23:1 (4.80:1
on the alternate background), white on the green button 5.34:1, green text 6.25:1, red
text 6.29:1 (5.77:1 on the soft red), band text 16.49:1, band muted 8.36:1, red on dark
6.78:1, green on dark 10.12:1, dark-theme pairs 5.71:1 to 16.56:1.

## Measurement

No baseline can be taken before release. After release, the 22 Nov measurement plan
applies unchanged (`measurement-baseline.md` there): Search Console and Bing queries for
N1, S1 and N5, and a dated re-run of the brand and category prompts. Movement after the
release is observational, not proof the rewrite caused it.

## Refresh trigger

Re-run when Search Console has 28 days of data after release, when prices launch (Offer
and the pricing FAQ), or by 8 Mar 2027.
