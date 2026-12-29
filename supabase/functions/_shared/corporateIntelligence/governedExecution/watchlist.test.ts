import { assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { watchSpec } from './watchlist.ts';

const LISTING = 'https://www.farfetch.com/shopping/women/black-leather-biker-jacket-item-12345.aspx';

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
