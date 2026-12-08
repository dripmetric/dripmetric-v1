# Security: what Dripmetric reads from your Stripe

Canonical: [Security: what Dripmetric reads from your Stripe](https://dripmetric.com/security)

Locale: en

Purpose: How Dripmetric reads Stripe with a restricted, read-only key: the eight permissions and what each is for, what is never read or stored, revoking the key, who owns the project, and how data is kept

Content updated: 2026-12-08

Source revision: site-2026-12-08

Maintenance owner: Dripmetric (hello@dripmetric.com)

[Topic map](https://dripmetric.com/llm/topics/policies.md) · [Complete scoped map](https://dripmetric.com/sitemap.md)

**Dripmetric reads your Stripe account with a restricted, read-only key.** It cannot charge, refund or change a setting. This page lists the eight permissions the key needs, what each one is for, what Dripmetric never reads or stores, and how you stay in control.

## Read-only by construction {#read-only}

- **Only restricted keys are accepted.** A full secret key can move money, so Dripmetric refuses one before it is stored.
- **Reading is all it does.** Dripmetric only ever asks Stripe for data. It never sends Stripe a request that creates, changes or deletes anything.
- **Your key stays out of sight.** It is stored encrypted. Neither the key nor Stripe's own error messages are ever written to a log or shown on a screen.
- **Connecting is rate-limited.** A project can try only a few keys an hour, so the connect form cannot be used to test stolen keys.

## The eight Stripe permissions {#permissions}

You create the key yourself, in your Stripe dashboard. Set these eight permissions to **Read** and leave everything else at **None**.

| Stripe permission | What Dripmetric uses it for |
|---|---|
| Events | New payments, failures, cancellations, refunds and disputes, checked every few minutes |
| Customers | Tying a payment to a person, by the id your app already sends |
| Checkout Sessions | Checkouts started and not finished |
| Invoices | Your last 90 days of history, read once, when you connect |
| Subscriptions | Trials and subscription state in that history |
| PaymentIntents | Why a first payment was declined (Stripe's decline code) |
| Charges | The decline code on a failed charge |
| Disputes | Disputed payments, counted as money lost |

## What is never read or stored {#not-stored}

Dripmetric does not read or store card numbers, bank details, or your customers' names or email addresses from Stripe. It stores amounts, currencies, times, Stripe's decline codes and your own reference for each customer.

## You stay in control {#control}

- **Revoke the key at any time.** Revoke it in Stripe and Dripmetric's next read records that it was revoked, and stops. Your project page says so in plain words.
- **You own the project.** You are its owner, and we join as a member you can remove in one click. A member can never remove the owner.
- **Delete a customer's data.** Deleting one of your customers removes every row about them.
- **Your customers are never contacted.** No part of Dripmetric sends anything to the people who use your product.

## How your data is kept {#storage}

- **Encrypted at rest.** Stripe keys, and the email addresses your app sends with its events, are stored encrypted.
- **Walled off.** Each client's data is separated in the database itself, not only in the app.
- **Hidden identities on the free level.** Its pages never show a person's email, name or user id.
- **Counts, not people, in recommendations.** The evidence behind a recommendation is built from totals; anything that would identify a person is refused.
- **A report link that shows only the report.** The monthly report's share link opens that one report, expires after 90 days and is hidden from search engines.

## Frequently asked questions {#faq}

### Can Dripmetric move money or change my Stripe?

No. Dripmetric accepts only a restricted, read-only key and refuses full secret keys, so it cannot charge, refund or change a setting.

### Who owns the data?

You do. You own the project and Dripmetric joins it as a member. Remove us in one click, at any time.

### Is my data safe?

Each project is walled off in the database itself, your Stripe key is stored encrypted, and identities are hidden on the free level.

### What happens when I revoke the key?

Dripmetric's next read finds the key revoked, records it and stops. Nothing new is read from your Stripe after that.

### I don't use Stripe. What does Dripmetric read then?

Only the payment events you choose to send, from the webhook handler you already have. Stripe is the only billing system Dripmetric reads directly today. See [how setup works](https://dripmetric.com/docs#paid-events).
