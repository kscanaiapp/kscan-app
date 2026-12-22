/**
 * Build 42 customer experience: an empty shelf is worth a short extra wait.
 *
 * At the 3.0 s first-paint deadline the fast path aborted a provider call that was
 * still running even when nothing had arrived, so the customer saw "no results" for
 * a search that was about to answer (slowest observed success: 3.47 s). The collector
 * now keeps waiting, for a bounded grace period, ONLY while it has nothing usable.
 * The calls are already in flight, so no extra provider request is made.
 */
import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { collectBounded, EMPTY_SHELF_GRACE_MS } from './commerceFastPath.ts';
import { FAST_COMMERCE_DEADLINE_MS } from './commerceFunnelConfig.ts';
import { getFastCommerceResults } from './scanCommerceRouter.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type V = { n: number };
const task = (key: string, ms: number, n: number) => ({
  key, promise: sleep(ms).then((): V => ({ n })), onTimeout: { n: 0 } as V,
});
const hasUsable = (settled: V[]) => settled.some((v) => v.n > 0);

Deno.test('grace keeps a late answer when the shelf would otherwise be empty', async () => {
  const out = await collectBounded<V>([task('shopping', 120, 4)], { deadlineMs: 50, graceMs: 300, hasUsable });
  assertEquals(out.values.get('shopping'), { n: 4 });
  assertEquals(out.timedOutKeys, []);
  assert(out.elapsedMs < 280, 'closes on the first usable answer, not at the end of the grace period');
});

Deno.test('grace never delays a shelf that already has something to show', async () => {
  const out = await collectBounded<V>(
    [task('shopping', 10, 1), task('poshmark', 400, 5)],
    { deadlineMs: 60, graceMs: 300, hasUsable },
  );
  assertEquals(out.timedOutKeys, ['poshmark']);
  assert(out.elapsedMs < 200, `took ${out.elapsedMs} ms`);
});

Deno.test('an empty first answer during grace does not hide a later usable one', async () => {
  const out = await collectBounded<V>(
    [task('shopping', 90, 0), task('poshmark', 150, 2)],
    { deadlineMs: 50, graceMs: 300, hasUsable },
  );
  assertEquals(out.values.get('poshmark'), { n: 2 });
});

Deno.test('grace is bounded: a provider that never answers still ends the wait', async () => {
  const out = await collectBounded<V>([task('shopping', 900, 4)], { deadlineMs: 40, graceMs: 80, hasUsable });
  assertEquals(out.timedOutKeys, ['shopping']);
  assert(out.elapsedMs < 400, `took ${out.elapsedMs} ms`);
});

Deno.test('without graceMs the collector behaves exactly as before', async () => {
  const out = await collectBounded<V>([task('shopping', 200, 4)], { deadlineMs: 40 });
  assertEquals(out.timedOutKeys, ['shopping']);
  assert(out.elapsedMs < 180);
});

Deno.test('deadline plus grace stays inside the 5 s inline-commerce budget', () => {
  assert(EMPTY_SHELF_GRACE_MS > 0);
  assert(FAST_COMMERCE_DEADLINE_MS + EMPTY_SHELF_GRACE_MS <= 4_500);
});

Deno.test('fast path: a shopping answer 400 ms after the deadline fills the shelf with one provider call', async () => {
  const keep = ['SHOPPING_SERPER_API_KEY', 'SHOPPING_BRAVE_API_KEY', 'SHOPPING_ENABLED', 'POSHMARK_ENABLED', 'POSHMARK_RAPIDAPI_KEY', 'RAPIDAPI_KEY'];
  const saved = keep.map((k) => [k, Deno.env.get(k)] as const);
  keep.forEach((k) => Deno.env.delete(k));
  Deno.env.set('SHOPPING_SERPER_API_KEY', 'test-only');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((_u: unknown, init?: RequestInit) => {
    calls += 1;
    return new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(new Response(JSON.stringify({
        shopping: [1, 2, 3].map((i) => ({
          title: `Black Leather Jacket ${i}`, link: `https://shop${i}.test/p/${i}`,
          source: `Shop ${i}`, price: '$120.00', imageUrl: `https://img.example.com/${i}.jpg`,
        })),
      }), { status: 200 })), FAST_COMMERCE_DEADLINE_MS + 400);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  }) as typeof fetch;
  try {
    const result = await getFastCommerceResults({
      mode: 'image',
      identification: { item_type: 'leather jacket', category: 'outerwear', color: 'black' },
      searchQueries: [`black leather jacket grace ${crypto.randomUUID()}`],
    });
    assert(result.products.length > 0, 'the late answer reaches the customer');
    assertEquals(calls, 1, 'no additional provider request');
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
});
