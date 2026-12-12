# Dripmetric with PostHog

Canonical: [Dripmetric with PostHog](https://dripmetric.com/compare/posthog)

Locale: en

Purpose: How Dripmetric and PostHog work together: what each one does, how PostHog forwards events with no code, how payments are joined in, and links from the map to session replays; dated and sourced

Content updated: 2026-12-12

Source revision: site-2026-12-12

Maintenance owner: Dripmetric (hello@dripmetric.com)

[Topic map](https://dripmetric.com/llm/topics/comparisons.md) · [Complete scoped map](https://dripmetric.com/sitemap.md)

**Keep PostHog for exploring your product.** It does analytics, session replay, feature flags, experiments and surveys. **Dripmetric does one job beside it:** it takes the events PostHog already collects, joins them with your Stripe payments, read-only, and shows on one map where your signups drop before they pay.

Facts about PostHog come from its own documentation, checked on 8 November 2026. See [Sources](https://dripmetric.com/compare/posthog#sources).

## What each one does {#roles}

|                 | PostHog                                                          | Dripmetric                                                        |
| --------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| Its job         | Explore your product: analytics, replay, flags, experiments      | Show where signups drop before they pay, and what it costs        |
| How you use it  | Build the funnels, insights and dashboards you want              | Open one ready-made map, and get a message when something needs you |
| Payments        | Revenue analytics (beta), through its data warehouse or events   | Stripe read directly with a read-only key, 90 days on day one     |

## How they work together {#together}

1. **Your events, sent once.** PostHog forwards your events to Dripmetric with no code, so nothing changes in your app. You match your own event names once.
2. **Payments joined in.** Dripmetric reads Stripe and joins each payment to the same person.
3. **From the map to the replay.** On a paid plan, each person on the map links straight to the same person in PostHog, so you can watch what happened where they stopped.

See [how setup works](https://dripmetric.com/docs).

## FAQ {#faq}

### Do I need to change my PostHog setup?

No. PostHog keeps working as it does today and forwards your events to Dripmetric with no code.

### I already have funnels in PostHog. What does Dripmetric add?

Your payments, read from Stripe and joined to the same people. Every step checked against its own history, without building anything. And the people stuck at each step, with what they are worth.

### Does Dripmetric do session replay or feature flags?

No. Those stay in PostHog. On a paid plan, each person on Dripmetric's map links to their replays there.

## Sources {#sources}

- PostHog, [Documentation](https://posthog.com/docs): products. Accessed 8 November 2026.
- PostHog, [Getting started with revenue analytics](https://posthog.com/docs/revenue-analytics/start-here): beta status and sources. Accessed 8 November 2026.
