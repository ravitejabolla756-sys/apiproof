/**
 * Deterministic source used only by offline test scans.
 *
 * Keeping the scan and verification fixture in one place is important: the
 * production path always reads the exact remote commit, while the offline
 * path must produce the same bytes at both boundaries so source-digest
 * verification remains meaningful.
 */
export function createSyntheticTestFixtureFiles(repositoryName: string): Map<string, string> {
  return new Map([
    ['package.json', JSON.stringify({
      name: repositoryName,
      // Keep this synthetic fixture inside the reviewed coupon-removal cohort
      // (>=17 <18); older v16 fixtures correctly produce no affected finding.
      dependencies: { stripe: '^17.0.0', twilio: '^3.80.0' },
    }, null, 2)],
    ['src/billing.ts', `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export async function createCustomerSubscription(customerId: string, priceId: string, couponId: string) {
  return stripe.subscriptions.create({
    customer: customerId,
    items: [{ price: priceId }],


    coupon: couponId
  });
}

`],
    ['pnpm-lock.yaml', "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      stripe:\n        specifier: ^17.0.0\n        version: 17.0.0\n      twilio:\n        specifier: ^3.80.0\n        version: 3.84.0\n"],
  ]);
}
