import test from "node:test";
import assert from "node:assert/strict";
import { createLikedTrackPages } from "../src/utils/likedTrackPages.ts";
import type { LikedPageItem } from "../src/utils/likedTrackPages.ts";
import type { Track } from "../src/types/index.ts";

function makeIndex(count: number): LikedPageItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i + 1),
    albumId: i % 2 === 0 ? String(i + 100) : null,
  }));
}

function makeTracks(items: LikedPageItem[]): Track[] {
  return items.map((item) => ({
    id: item.id,
    title: `Track ${item.id}`,
    artists: [],
    durationMs: 180000,
    albumId: item.albumId ?? undefined,
  }));
}

function fixture(count: number) {
  const calls: number[] = [];
  const pages = createLikedTrackPages(makeIndex(count), async (items) => {
    calls.push(items.length);
    return makeTracks(items);
  });

  return { calls, pages };
}

test("liked pages: first request loads exactly 25", async () => {
  const { pages, calls } = fixture(133);
  const result = await pages.first();

  assert.deepEqual(calls, [25]);
  assert.equal(result.tracks.length, 25);
  assert.equal(result.total, 133);
  assert.equal(result.complete, false);
});

test("liked pages: no automatic full collection loading", async () => {
  const { pages, calls } = fixture(5000);
  await pages.first();
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(calls, [25]);
  assert.equal(pages.read().consumed, 25);
});

test("liked pages: repeated first page uses memory", async () => {
  const { pages, calls } = fixture(133);
  const first = await pages.first();

  for (let i = 0; i < 100; i += 1) {
    assert.strictEqual(await pages.first(), first);
  }

  assert.deepEqual(calls, [25]);
});

test("liked pages: 100 parallel requests are deduplicated", async () => {
  const { pages, calls } = fixture(133);

  await Promise.all(
    Array.from({ length: 100 }, () => pages.first())
  );

  assert.deepEqual(calls, [25]);
});

test("liked pages: concurrent next requests load one page", async () => {
  const { pages, calls } = fixture(133);

  await pages.first();

  await Promise.all(
    Array.from({ length: 50 }, () => pages.next())
  );

  assert.deepEqual(calls, [25, 25]);
  assert.equal(pages.read().tracks.length, 50);
});

test("liked pages: scrolling through 133 tracks", async () => {
  const { pages, calls } = fixture(133);

  await pages.first();

  while (!pages.read().complete) {
    await pages.next();
  }

  assert.deepEqual(calls, [25, 25, 25, 25, 25, 8]);
  assert.equal(pages.read().tracks.length, 133);
  assert.equal(pages.read().tracks[132].id, "133");
});

test("liked pages: full loading reuses initial page", async () => {
  const { pages, calls } = fixture(133);

  await pages.first();
  const result = await pages.all();

  assert.deepEqual(calls, [25, 100, 8]);
  assert.equal(result.tracks.length, 133);
  assert.equal(result.complete, true);
});

test("liked pages: already loaded metadata is never requested twice", async () => {
  const seen = new Set<string>();

  const pages = createLikedTrackPages(makeIndex(5000), async (items) => {
    assert.ok(items.length <= 100);

    for (const item of items) {
      assert.equal(seen.has(item.id), false);
      seen.add(item.id);
    }

    return makeTracks(items);
  });

  await pages.first();
  await pages.next();
  await pages.all();

  assert.equal(seen.size, 5000);
  assert.equal(pages.read().tracks.length, 5000);
});

test("liked pages: empty collection makes no requests", async () => {
  const { pages, calls } = fixture(0);

  await pages.first();
  await pages.next();
  await pages.all();

  assert.deepEqual(calls, []);
  assert.equal(pages.read().complete, true);
});

test("liked pages: collection smaller than 25", async () => {
  const { pages, calls } = fixture(7);

  await pages.first();
  await pages.next();

  assert.deepEqual(calls, [7]);
  assert.equal(pages.read().complete, true);
});

test("liked pages: original array remains unchanged", async () => {
  const { pages } = fixture(133);

  const first = await pages.first();
  const original = first.tracks;
  const saved = JSON.stringify(original);

  await pages.next();
  await pages.all();

  assert.equal(original.length, 25);
  assert.equal(JSON.stringify(original), saved);
  assert.notStrictEqual(original, pages.read().tracks);
});

test("liked pages: network failure permits retry", async () => {
  let calls = 0;

  const pages = createLikedTrackPages(makeIndex(133), async (items) => {
    calls += 1;
    if (calls === 2) throw new Error("Network failure");
    return makeTracks(items);
  });

  await pages.first();
  await assert.rejects(pages.next());

  assert.equal(pages.read().consumed, 25);
  assert.equal(pages.read().tracks.length, 25);

  await pages.next();

  assert.equal(pages.read().consumed, 50);
  assert.equal(calls, 3);
});

test("liked pages: late result ignored after disposal", async () => {
  let release!: (value: Track[]) => void;

  const pages = createLikedTrackPages(
    makeIndex(133),
    () => new Promise<Track[]>((resolve) => {
      release = resolve;
    })
  );

  const pending = pages.first();
  await Promise.resolve();

  pages.dispose();
  release(makeTracks(makeIndex(25)));

  await assert.rejects(pending);

  assert.equal(pages.read().tracks.length, 0);
  await assert.rejects(pages.first());
});

test("liked pages: missing metadata does not cause endless loading", async () => {
  let calls = 0;

  const pages = createLikedTrackPages(makeIndex(133), async (items) => {
    calls += 1;
    return makeTracks(items.slice(1));
  });

  const result = await pages.all();

  assert.equal(calls, 2);
  assert.equal(result.consumed, 133);
  assert.equal(result.tracks.length, 131);
  assert.equal(result.complete, true);
});

test("liked pages: missing entire first batch advances cursor", async () => {
  let calls = 0;

  const pages = createLikedTrackPages(makeIndex(50), async (items) => {
    calls += 1;
    return calls === 1 ? [] : makeTracks(items);
  });

  await pages.first();
  assert.equal(pages.read().consumed, 25);

  await pages.next();

  assert.equal(pages.read().tracks[0].id, "26");
  assert.equal(pages.read().complete, true);
});

test("liked pages: original index order restored", async () => {
  const pages = createLikedTrackPages(makeIndex(25), async (items) =>
    makeTracks(items).reverse()
  );

  const result = await pages.first();

  assert.equal(result.tracks[0].id, "1");
  assert.equal(result.tracks[24].id, "25");
});

test("liked pages: album identifiers preserved", async () => {
  const index = makeIndex(25);

  const pages = createLikedTrackPages(index, async (items) => {
    assert.deepEqual(items, index);
    return makeTracks(items);
  });

  const result = await pages.first();

  assert.equal(result.tracks[0].albumId, "100");
  assert.equal(result.tracks[1].albumId, undefined);
});

test("liked pages: restoration to 100 tracks", async () => {
  const { pages, calls } = fixture(133);
  const result = await pages.ensure(100);

  assert.deepEqual(calls, [100]);
  assert.equal(result.tracks.length, 100);
});

test("liked pages: invalid counts rejected", async () => {
  const { pages, calls } = fixture(133);

  await assert.rejects(pages.ensure(-1));
  await assert.rejects(pages.ensure(Infinity));
  await assert.rejects(pages.ensure(1.5));
  await assert.rejects(pages.ensure(NaN));

  assert.deepEqual(calls, []);
});

test("liked pages: simultaneous scroll and full loading", async () => {
  const { pages, calls } = fixture(133);

  await pages.first();

  await Promise.all([
    pages.next(),
    pages.all(),
    pages.next(),
    pages.all(),
  ]);

  assert.equal(pages.read().tracks.length, 133);
  assert.equal(calls.reduce((sum, size) => sum + size, 0), 133);
  assert.equal(new Set(pages.read().tracks.map((t) => t.id)).size, 133);
});

test("liked pages: completed collection stays cached", async () => {
  const { pages, calls } = fixture(133);

  await pages.all();
  const count = calls.length;

  await pages.first();
  await pages.next();
  await pages.all();

  assert.equal(calls.length, count);
});

test("liked pages: independent sessions", async () => {
  const first = fixture(133);
  const second = fixture(5000);

  await first.pages.first();
  await second.pages.first();

  first.pages.dispose();
  await second.pages.next();

  assert.equal(second.pages.read().tracks.length, 50);
  assert.equal(first.pages.read().tracks.length, 25);
});
