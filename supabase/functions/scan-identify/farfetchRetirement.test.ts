/**
 * Build 42: the direct Farfetch integration is retired. Farfetch listings found by
 * retailer-neutral search must keep reaching the customer, with no call to the
 * retired enrichment host and no dependence on its environment variables.
 */
import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { getFastCommerceResults, getScanCommerceResults } from './scanCommerceRouter.ts';
import { refreshWatchObservation } from '../commerce-watch-refresh/watchRefreshObservation.ts';
import { watchSpec } from '../_shared/corporateIntelligence/governedExecution/watchlist.ts';

const LISTING = 'https://www.farfetch.com/shopping/women/black-leather-biker-jacket-item-12345.aspx';

async function withSearch<T>(run: (hosts: string[]) => Promise<T>): Promise<T> {
  const env: Record<string, string> = {
    SHOPPING_SERPER_API_KEY: 'test-only', FARFETCH3_ENABLED: 'true', FARFETCH3_RAPIDAPI_KEY: 'test-only',
  };
  const cleared = ['POSHMARK_ENABLED', 'KICKSCREW_ENABLED', 'RAPIDAPI_KEY', 'SHOPPING_BRAVE_API_KEY', 'SHOPPING_ENABLED'];
  const saved = [...Object.keys(env), ...cleared].map((k) => [k, Deno.env.get(k)] as const);
  cleared.forEach((k) => Deno.env.delete(k));
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const realFetch = globalThis.fetch;
  const hosts: string[] = [];
  globalThis.fetch = ((u: string | URL | Request) => {
    hosts.push(new URL(u instanceof Request ? u.url : String(u)).host);
    return Promise.resolve(Response.json({
      shopping: [{
        title: 'Black Leather Biker Jacket', link: LISTING, source: 'Farfetch', price: '$950.00',
        imageUrl: 'https://img.example.com/jacket.jpg',
      }],
    }));
  }) as typeof fetch;
  try {
    return await run(hosts);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}

const input = (tag: string) => ({
  mode: 'image' as const,
  identification: { item_type: 'leather jacket', category: 'outerwear', color: 'black' },
  searchQueries: [`black leather biker jacket ${tag}`],
});

for (const [label, get] of [['fast', getFastCommerceResults], ['inline', getScanCommerceResults]] as const) {
  Deno.test(`${label} path: a Farfetch listing still reaches the shelf without the retired host`, async () => {
    await withSearch(async (hosts) => {
      const result = await get(input(`retire-${label}`));
      const offer = result.products.find((p) => p.productUrl === LISTING);
      assert(offer, 'the retailer-neutral listing was lost');
      assertEquals(offer.source, 'Farfetch');
      assertEquals(offer.price, '$950.00');
      assertEquals(hosts.filter((h) => h.includes('rapidapi')), []);
      assertEquals(result.providersTried.includes('farfetch'), false);
    });
  });
}

Deno.test('a leftover Farfetch watch degrades to "could not confirm" and never to a price change', async () => {
  await withSearch(async (hosts) => {
    const out = await refreshWatchObservation({ source: 'farfetch', canonicalUrl: LISTING, currency: 'USD' });
    assertEquals(out.observation, { status: 'not_resolved', priceAmount: null, currency: null });
    assertEquals(out.metadata.errorCode, 'unsupported_provider');
    assertEquals(hosts, []);
  });
});

Deno.test('no deployable function source reads a Farfetch, Fashion4 or Similar-Clothes credential', async () => {
  const root = new URL('../', import.meta.url);
  const offenders: string[] = [];
  const walk = async (dir: URL) => {
    for await (const e of Deno.readDir(dir)) {
      const next = new URL(e.name + (e.isDirectory ? '/' : ''), dir);
      if (e.isDirectory) await walk(next);
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) {
        const src = await Deno.readTextFile(next);
        if (/FARFETCH3_|FASHION4_|SIMILAR_CLOTHES_|farfetch3Provider/.test(src)) offenders.push(next.pathname);
      }
    }
  };
  await walk(root);
  assertEquals(offenders, []);
});

Deno.test('Elise cannot save a Farfetch listing to the Watchlist, because nothing can re-check its price', () => {
  const product = (productUrl: string) => ({
    listing: { type: 'retail', title: 'Jacket', price: '$950.00', currency: 'USD', productUrl, source: 'x' },
    target: { provenance: { sourceId: 'fixture-1' } },
  }) as unknown as Parameters<typeof watchSpec>[0];
  const saved = Deno.env.get('KICKSCREW_ENABLED');
  Deno.env.set('KICKSCREW_ENABLED', 'true');
  try {
    assertEquals(watchSpec(product('https://www.kickscrew.com/products/jacket')).source, 'kickscrew');
    assertThrows(() => watchSpec(product(LISTING)), Error, 'unsupported_listing');
  } finally {
    saved === undefined ? Deno.env.delete('KICKSCREW_ENABLED') : Deno.env.set('KICKSCREW_ENABLED', saved);
  }
});
