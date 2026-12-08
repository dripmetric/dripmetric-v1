# Delivery summary — 8 Dec 2026

State: **implemented locally**, checked, not released. Nothing here has been crawled,
indexed or cited yet, and nothing promises that it will be.

## What changed

- **Home page** (`apps/site/src/app/page.tsx` and `src/components/home/*`): a sourced
  pain headline, the problem with three sourced figures, three steps with a simulated
  audit, the monthly deliverables, trust, fit, eight FAQs and the waitlist. One H1, eight
  sections, 1,110 words. New palette ("ledger": paper, ink, loss red, money-kept green).
- **Metadata**: title, description, share title, theme colours, web manifest, favicon,
  icons and `og.png` redrawn.
- **Structured data**: Organization and SoftwareApplication descriptions rewritten; a
  Service node for the audit on `/`; no Offer, no Person, no ratings.
- **New page** `/security`: from `docs/security.md` §3–4 and the guide's trust table only.
- **Depth pages corrected**: `/about` rewritten; `/leaks`, `/docs`, `/compare` and
  `/compare/posthog` no longer say Dripmetric "never connects" to billing; `/leaks` cites
  Churnkey's 22% instead of an unsupported Recurly figure; `/privacy` no longer mentions
  the beta.
- **Markdown copies**: `content/index.body.md` rewritten; `content/inventory.json`
  summary, purposes and dates updated; `/security` added; `pnpm site:markdown` run.

## How it was checked

- `pnpm site:check`: PASS (source and rendered): one H1, section and word budget,
  descriptions 70–160 characters, canonicals, FAQPage questions visible, no Person, hub
  ItemLists, no package-registry references, no private rules, event names in the
  catalog, `llms.txt` links resolve.
- `pnpm verify` through `pnpm ready` before the commit (see the commit).
- Screenshots of the home page, desktop light and dark and phone, reviewed by eye.

## What remains with the founder

1. Confirm the free money audit as the single ask, and the waitlist (not a booking link)
   as its form, before launch.
2. Prices, plan names and the Offer markup: only on the day prices go live.
3. The 22 Nov outside fixes still apply: deprecate the old npm package and README (A6),
   claim Search Console and Bing (A7), and directory listings (A12).
4. After release: take the baseline in the 22 Nov measurement plan for N1, S1 and N5.
