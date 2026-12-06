/**
 * The setup kit for done-for-you installs (M16).
 *
 * Many of the founders this service is for built their app with an AI builder
 * (Lovable, Replit, Bolt, Cursor) and will not read a code snippet: they paste a
 * prompt. So the kit is a prompt, plus the one line of Stripe Checkout code that the
 * prompt asks for — because that line is what lets a Stripe payment be tied to the
 * person who made it (`client_reference_id` on the session, `metadata.userId` on the
 * subscription, both read by the Stripe sync in M15).
 *
 * Pure, like the rest of the generator: it takes the project's own steps, so the
 * prompt names their funnel rather than a generic one.
 */

export interface BuilderKitInput {
  host: string;
  publishableKey: string;
  steps: readonly { label: string; eventName: string; position: number }[];
  /** True when Stripe is connected: then the app must NOT send payment events itself. */
  stripeConnected: boolean;
}

export interface BuilderKit {
  /** Paste into the AI builder's chat. */
  prompt: string;
  /** The Checkout Session lines, for founders who edit code themselves. */
  checkoutCode: string;
}

/** The environment variable the server code reads the secret key from. Never a literal. */
export const SECRET_KEY_ENV = 'DRIPMETRIC_SECRET_KEY';

export const CHECKOUT_CODE = `// Where your server creates the Stripe Checkout Session:
const session = await stripe.checkout.sessions.create({
  // ...your existing options...
  client_reference_id: user.id, // ties this checkout's payment to the person
  subscription_data: { metadata: { userId: user.id } }, // ...and every renewal after it
});`;

export function generateBuilderKit(input: BuilderKitInput): BuilderKit {
  const steps = [...input.steps]
    .sort((a, b) => a.position - b.position)
    .map((step) => `   - "${step.label}": send the event "${step.eventName}" when it is done.`)
    .join('\n');

  const lines = [
    'Add Dripmetric analytics to this app. Follow these rules exactly.',
    '',
    `1. In the browser, load Dripmetric with the publishable key ${input.publishableKey} and the host ${input.host}. Call identify(userId, { email }) as soon as the user signs in.`,
    '',
    '2. Track these steps of the product, with exactly these event names:',
    steps || '   - (no steps configured yet: track "Signed Up" and "Activated")',
    '',
    `3. On the SERVER, where the Stripe Checkout Session is created, send the event "Checkout Started" with the properties plan, amount (in cents), currency and type ("purchase" or "trial"). Use the secret key from the environment variable ${SECRET_KEY_ENV}. Never put the secret key in browser code or in a literal string.`,
    '',
    "4. In the same place, set client_reference_id to the signed-in user's id, and subscription_data.metadata.userId to the same id, like this:",
    '',
    CHECKOUT_CODE,
    '',
    input.stripeConnected
      ? '5. Do NOT send payment events (Subscription Started, Payment Failed and so on) yourself. Dripmetric reads them from Stripe; sending them as well would only be ignored.'
      : '5. In the Stripe webhook handler, send "Subscription Started" with plan, amount, currency and interval on the first paid invoice above zero (trials create zero-amount invoices).',
    '',
    'Do not change anything else.',
  ];
  return { prompt: lines.join('\n'), checkoutCode: CHECKOUT_CODE };
}
