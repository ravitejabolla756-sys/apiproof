import { describe, expect, it } from 'vitest';
import { TypeScriptRepositoryAnalyzer } from '../packages/analyzers/src/typescript/index.js';

const analyzer = new TypeScriptRepositoryAnalyzer();
const provider = { id: 'stripe', packageName: 'stripe', constructorExports: ['Stripe'] };

async function scan(files: Record<string, string>) {
  return analyzer.analyze(files, provider);
}

describe('bounded TypeScript reachability', () => {
  it('follows local call edges from exported roots and identifies an unreferenced private function', async () => {
    const result = await scan({ 'main.ts': `
      import type Stripe from 'stripe';
      export function handler(stripe: Stripe) {
        helper(stripe);
        stripe.customers.list();
        function nestedDead() { stripe.products.list(); }
      }
      function helper(stripe: Stripe) { stripe.customers.retrieve('id'); }
      function dead(stripe: Stripe) { stripe.invoices.list(); }
    ` });
    const call = (symbol: string) => result.usages.find((usage) => usage.kind === 'method' && usage.symbol === symbol)?.reachability;
    expect(call('customers.list')).toEqual({ status: 'REACHABLE', reason: 'EXPORTED_ROOT' });
    expect(call('customers.retrieve')).toEqual({ status: 'REACHABLE', reason: 'STATIC_CALL_PATH' });
    expect(call('invoices.list')).toEqual({ status: 'UNREACHABLE', reason: 'NO_STATIC_PATH' });
    expect(call('products.list')).toEqual({ status: 'UNREACHABLE', reason: 'NO_STATIC_PATH' });
  });

  it('follows inline callback registration and does not root private constructors', async () => {
    const callback = await scan({ 'main.ts': `
      import type Stripe from 'stripe';
      export function handler(stripe: Stripe) { register(() => stripe.customers.list()); }
      function register(callback: () => unknown) { callback(); }
    ` });
    expect(callback.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'REACHABLE', reason: 'STATIC_CALL_PATH' });

    const privateConstructor = await scan({ 'main.ts': `
      import type Stripe from 'stripe';
      export class Client { private constructor(private stripe: Stripe) { stripe.customers.list(); } }
    ` });
    expect(privateConstructor.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'UNREACHABLE', reason: 'NO_STATIC_PATH' });

    const factory = await scan({ 'main.ts': `
      import type Stripe from 'stripe';
      export class Client {
        private constructor(private stripe: Stripe) { stripe.customers.list(); }
        static create(stripe: Stripe) { return new Client(stripe); }
      }
    ` });
    expect(factory.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'REACHABLE', reason: 'STATIC_CALL_PATH' });

    const ecmaPrivate = await scan({ 'main.ts': `
      import type Stripe from 'stripe';
      export class Client { #hidden(stripe: Stripe) { stripe.customers.list(); } }
    ` });
    expect(ecmaPrivate.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'UNREACHABLE', reason: 'NO_STATIC_PATH' });
  });

  it('does not infer unreachable when dynamic dispatch or incomplete snapshot evidence exists', async () => {
    const dynamic = await scan({ 'main.ts': `
      import type Stripe from 'stripe';
      function handler(stripe: Stripe) { stripe.customers.list(); }
      eval('handler(client)');
    ` });
    expect(dynamic.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'UNKNOWN', reason: 'DYNAMIC_DISPATCH' });

    const incomplete = await analyzer.analyze({
      'main.ts': `import type Stripe from 'stripe'; function dead(stripe: Stripe) { stripe.customers.list(); }`,
      '../outside.ts': 'export {};',
    }, provider);
    expect(incomplete.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'UNKNOWN', reason: 'ANALYSIS_INCOMPLETE' });
  });

  it('keeps module-level usages unknown until entrypoint selection is proven', async () => {
    const result = await scan({ 'main.ts': `import type Stripe from 'stripe'; const stripe = {} as Stripe; stripe.customers.list();` });
    const importUsage = result.usages.find((usage) => usage.kind === 'import');
    expect(importUsage?.reachability).toEqual({ status: 'UNKNOWN', reason: 'MODULE_ENTRYPOINT_UNPROVEN' });

    const helperCall = await scan({ 'main.ts': `import type Stripe from 'stripe'; function helper(stripe: Stripe) { stripe.customers.list(); } helper({} as Stripe);` });
    expect(helperCall.usages.find((usage) => usage.symbol === 'customers.list')?.reachability)
      .toEqual({ status: 'UNKNOWN', reason: 'MODULE_ENTRYPOINT_UNPROVEN' });
  });
});
