# Where SaaS signups drop before they pay

Canonical: [Where SaaS signups drop before they pay](https://dripmetric.com/leaks)

Locale: en

Purpose: The nine places a self-serve SaaS loses signups between first visit and renewal, by stage, in plain terms; why they matter, with outside research; and what a drop costs

Content updated: 2026-12-11

Source revision: site-2026-12-11

Maintenance owner: Dripmetric (hello@dripmetric.com)

[Topic map](https://dripmetric.com/llm/topics/product.md) · [Complete scoped map](https://dripmetric.com/sitemap.md)

Most signups stop somewhere between their first visit and their first payment, and most stop without an error, a complaint or an event that says so. These are the nine places it happens in a self-serve SaaS, and the nine Dripmetric marks on your map, from your product's events and your payments: on Stripe, read with a read-only key. Each one is a payment that never arrives, which is why some call them revenue leaks.

## Before they activate {#activate}

### Onboarding stall {#onboarding-stall}

Someone starts a step in your onboarding and stops making progress.

### Step completion collapse {#step-collapse}

Far fewer people than usual finish a step, which usually means something broke.

## Before they pay {#pay}

### Pricing quick exit {#pricing-quick-exit}

Someone opens your pricing page for the first time and leaves almost at once.

### High-intent user went quiet {#high-intent-quiet}

Someone who looked ready to buy stops using the product and never pays.

### Last-moment drop {#last-moment-drop}

Someone starts checkout and no payment follows.

### Trial ended unpaid {#trial-ended-unpaid}

A trial reaches its end date without a payment.

### Limit reached, no upgrade {#limit-reached}

Someone hits a limit of their plan and doesn't upgrade.

## After they pay {#stay}

### Payer going quiet {#payer-going-quiet}

A paying customer starts using the product much less than they used to.

### Cancelled or payment failed {#cancelled-or-failed}

A customer cancels, or a payment fails.

## Why it matters {#research}

- Most new users never reach the point where the product works for them: the average activation rate across 62 B2B SaaS companies was 37.5%. — [Userpilot, SaaS Product Metrics Benchmark Report 2025](https://userpilot.com/saas-product-metrics/)
- Most trials end without a payment: the median free-to-paid conversion rate across 200 software products was 8%. — [Kyle Poyar with ChartMogul and ProductLed, The SaaS Conversion Report, February 2026](https://chartmogul.com/reports/saas-conversion-report/)
- 22% of SaaS churn is a payment that failed, not a customer who chose to leave. — [Churnkey, Involuntary churn benchmarks, 2025, using Stripe's data](https://churnkey.co/blog/involuntary-churn-benchmarks/)

Third-party research, not Dripmetric data. The [trial-to-paid guide](https://dripmetric.com/guides/trial-to-paid-conversion) has the benchmarks in more depth.

## What a drop costs {#money}

Each drop shows what the people stuck there are worth at your own prices, with the working beside the number. It is labelled potential revenue, because it counts people who might have paid, not money that arrived. With no price set there is no money figure at all.

## Frequently asked questions {#faq}

### Where do SaaS signups usually drop?

Before they pay: in onboarding, at the pricing page, in checkout and at the end of a trial. On average fewer than four in ten new users activate, and the median product turns 8% of free signups into payers within six months, so most of the drop happens before anyone pays.

### How is a drop different from churn?

Churn is a paying customer leaving. Most drops happen before anyone pays — in onboarding, at pricing, in checkout, at the end of a trial — so they never show up in a churn number. Two of the nine, payer going quiet and cancelled or payment failed, are about paying customers.

### Do I need payment data?

Not to start. Some drops, such as an onboarding stall, show up from product events alone. The ones about not paying need to know who paid: on Stripe, from a read-only key Dripmetric reads directly; on any other provider, from one payment event your billing webhook sends, such as `Subscription Started`.

### Does Dripmetric fix the drops or contact my users?

Dripmetric never contacts your users. It shows you where people stop, what it is worth and how many are stuck there, and tells you when something new needs you; what to change in your product stays your call.
