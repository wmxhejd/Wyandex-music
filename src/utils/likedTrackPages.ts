import type { Track } from "../types";

export interface LikedPageItem {
  id: string;
  albumId?: string | null;
}

export interface LikedPageSnapshot {
  tracks: Track[];
  consumed: number;
  total: number;
  complete: boolean;
}

export const LIKED_PAGE_SIZE = 25;
export const LIKED_MAX_BATCH_SIZE = 100;

export function createLikedTrackPages(
  index: readonly LikedPageItem[],
  fetchBatch: (items: LikedPageItem[]) => Promise<Track[]>
) {
  const items = index.map((item) => ({ ...item }));

  let snapshot: LikedPageSnapshot = {
    tracks: [],
    consumed: 0,
    total: items.length,
    complete: items.length === 0,
  };

  let inflight: Promise<void> | null = null;
  let disposed = false;

  const assertActive = () => {
    if (disposed) {
      throw new Error("Загрузка любимых треков отменена");
    }
  };

  const read = (): LikedPageSnapshot => snapshot;

  const loadBatch = (size: number): Promise<void> => {
    assertActive();

    if (inflight) return inflight;
    if (snapshot.complete) return Promise.resolve();

    const start = snapshot.consumed;
    const end = Math.min(start + size, items.length);
    const batch = items.slice(start, end).map((item) => ({ ...item }));

    const request = Promise.resolve()
      .then(() => {
        assertActive();
        return fetchBatch(batch);
      })
      .then((result) => {
        assertActive();

        if (
          !Array.isArray(result) ||
          result.some((track) =>
            !track ||
            typeof track.id !== "string" ||
            !track.id
          )
        ) {
          throw new Error("Некорректная порция любимых треков");
        }

        const requested = new Map<string, number>();

        for (let i = start; i < end; i += 1) {
          const id = items[i].id;
          if (!requested.has(id)) requested.set(id, i);
        }

        const ordered = [...result].sort((a, b) => {
          const first = requested.get(a.id) ?? end;
          const second = requested.get(b.id) ?? end;
          return first - second;
        });

        snapshot = {
          tracks: [...snapshot.tracks, ...ordered],
          consumed: end,
          total: items.length,
          complete: end === items.length,
        };
      })
      .finally(() => {
        if (inflight === request) inflight = null;
      });

    inflight = request;
    return request;
  };

  const ensure = async (count: number): Promise<LikedPageSnapshot> => {
    assertActive();

    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("Некорректный размер страницы");
    }

    const target = Math.min(count, items.length);

    while (snapshot.consumed < target) {
      const remaining = target - snapshot.consumed;
      await loadBatch(Math.min(remaining, LIKED_MAX_BATCH_SIZE));
      assertActive();
    }

    return snapshot;
  };

  const first = () => ensure(LIKED_PAGE_SIZE);

  const next = () =>
    ensure(snapshot.consumed + LIKED_PAGE_SIZE);

  const all = () => ensure(items.length);

  const dispose = () => {
    disposed = true;
  };

  return { read, first, next, ensure, all, dispose };
}
