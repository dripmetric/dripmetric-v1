/**
 * Stripe's cancellation reasons (packages/ingest/src/stripe/map.ts,
 * STRIPE_CANCEL_FEEDBACK), in the founder's words (M25). An unknown value reads as
 * "another reason" rather than leaking Stripe's internal spelling onto the page.
 */
const WORDS: Record<string, string> = {
  customer_service: 'Customer service',
  low_quality: 'Quality was not good enough',
  missing_features: 'Missing features',
  other: 'Another reason',
  switched_service: 'Switched to another product',
  too_complex: 'Too complex',
  too_expensive: 'Too expensive',
  unused: 'Not using it enough',
};

export function cancelFeedbackWords(feedback: string | null): string {
  if (feedback === null) return 'Picked no reason';
  return WORDS[feedback] ?? 'Another reason';
}
