import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { Track } from '../types';
import {
  createLikedTrackPages,
  type LikedPageItem as LikedIndexItem,
} from "../utils/likedTrackPages";

const LIKED_CACHE_TTL_MS = 300_000;
const LIKED_CACHE_TRACK_LIMIT = 1000;

function createLikedIndexCache(
  fetchIndex: () => Promise<LikedIndexItem[]>,
  now: () => number = Date.now
) {
  let entry: { items: LikedIndexItem[]; fetchedAt: number } | null = null;
  let inflight: Promise<LikedIndexItem[]> | null = null;
  let generation = 0;

  const read = (): LikedIndexItem[] | null => {
    if (!entry) return null;

    const age = now() - entry.fetchedAt;

    if (age < 0 || age >= LIKED_CACHE_TTL_MS) {
      entry = null;
      return null;
    }

    return entry.items;
  };

  const load = (): Promise<LikedIndexItem[]> => {
    const cached = read();
    if (cached !== null) return Promise.resolve(cached);
    if (inflight) return inflight;

    const currentGeneration = generation;

    const request = Promise.resolve()
      .then(fetchIndex)
      .then((items) => {
        if (
          !Array.isArray(items) ||
          items.some((item) =>
            !item ||
            typeof item.id !== "string" ||
            !item.id ||
            (item.albumId != null && typeof item.albumId !== "string")
          )
        ) {
          throw new Error("Некорректный индекс любимых треков");
        }

        if (generation === currentGeneration) {
          entry = { items, fetchedAt: now() };
        }

        return items;
      })
      .finally(() => {
        if (inflight === request) inflight = null;
      });

    inflight = request;
    return request;
  };

  const invalidate = () => {
    generation += 1;
    entry = null;
    inflight = null;
  };

  const remove = (trackId: string) => {
    generation += 1;
    inflight = null;

    if (entry) {
      entry = {
        items: entry.items.filter((item) => item.id !== trackId),
        fetchedAt: entry.fetchedAt,
      };
    }
  };

  return { read, load, invalidate, remove };
}

type LikedPages = ReturnType<typeof createLikedTrackPages>;

function createLikedPagesStore(
  loadIndex: () => Promise<LikedIndexItem[]>,
  readIndex: () => LikedIndexItem[] | null,
  fetchBatch: (items: LikedIndexItem[]) => Promise<Track[]>,
  isMounted: () => boolean
) {
  let generation = 0;
  let current: {
    index: LikedIndexItem[];
    pages: LikedPages;
  } | null = null;
  let opening: Promise<LikedPages> | null = null;

  const invalidate = () => {
    generation += 1;
    current?.pages.dispose();
    current = null;
    opening = null;
  };

  const read = (): LikedPages | null => {
    if (!current) return null;
    if (readIndex() !== current.index) return null;
    return current.pages;
  };

  const open = (): Promise<LikedPages> => {
    const cached = read();

    if (cached) return Promise.resolve(cached);
    if (opening) return opening;

    if (current) {
      current.pages.dispose();
      current = null;
    }

    const requestGeneration = generation;

    const assertCurrent = () => {
      if (!isMounted() || generation !== requestGeneration) {
        throw new Error("Загрузка любимых треков отменена");
      }
    };

    const request = Promise.resolve()
      .then(async () => {
        assertCurrent();

        let index = await loadIndex();
        assertCurrent();

        if (readIndex() !== index) {
          index = await loadIndex();
          assertCurrent();
        }

        if (readIndex() !== index) {
          throw new Error("Индекс любимых треков изменился");
        }

        const pages = createLikedTrackPages(index, async (batch) => {
          assertCurrent();
          const result = await fetchBatch(batch);
          assertCurrent();
          return result;
        });

        if (index.length <= LIKED_CACHE_TRACK_LIMIT) {
          current = { index, pages };
        }

        return pages;
      })
      .finally(() => {
        if (opening === request) opening = null;
      });

    opening = request;
    return request;
  };

  const release = (pages: LikedPages) => {
    if (current?.pages === pages) {
      current = null;
    }
  };

  return { read, open, invalidate, release };
}

type LikedPagesStore = ReturnType<typeof createLikedPagesStore>;

interface LikedTracksCacheEntry {
  tracks: Track[];
  fetchedAt: number;
}

function createLikedTracksCache(
  fetchTracks: () => Promise<Track[]>,
  now: () => number = Date.now
) {
  let entry: LikedTracksCacheEntry | null = null;
  let generation = 0;
  let inflight: Promise<Track[]> | null = null;

  const read = (): Track[] | null => {
    if (!entry) return null;

    const age = now() - entry.fetchedAt;
    if (age < 0 || age >= LIKED_CACHE_TTL_MS) {
      entry = null;
      return null;
    }

    return entry.tracks;
  };

  const load = (): Promise<Track[]> => {
    const cached = read();

    if (cached !== null) return Promise.resolve(cached);
    if (inflight) return inflight;

    const requestGeneration = generation;

    const request = Promise.resolve()
      .then(fetchTracks)
      .then((tracks) => {
        if (!Array.isArray(tracks)) {
          throw new Error("Некорректный список любимых треков");
        }

        if (requestGeneration === generation) {
          entry = tracks.length <= LIKED_CACHE_TRACK_LIMIT
            ? { tracks, fetchedAt: now() }
            : null;
        }

        return tracks;
      })
      .finally(() => {
        if (inflight === request) inflight = null;
      });

    inflight = request;
    return request;
  };

  const invalidate = () => {
    generation += 1;
    entry = null;
    inflight = null;
  };

  const remove = (trackId: string) => {
    if (inflight) {
      generation += 1;
      inflight = null;
    }

    if (!entry) return;

    const tracks = entry.tracks.filter(
      (track) => String(track.id) !== trackId
    );

    if (tracks.length !== entry.tracks.length) {
      entry = { tracks, fetchedAt: entry.fetchedAt };
    }
  };

  const version = () => generation;

  return { read, load, invalidate, remove, version };
}

type LikedTracksCache = ReturnType<typeof createLikedTracksCache>;


interface LikesContextType {
  likedIds: Set<string>;
  likedTracksCache: LikedTracksCache;
  likedPagesStore: LikedPagesStore;
  likedTracksRevision: number;
  isLiked: (trackId: string) => boolean;
  toggleLike: (trackId: string) => Promise<void>;
  loadLikedTracks: () => Promise<void>;
}

const LikesContext = createContext<LikesContextType | null>(null);

export function LikesProvider({ children }: { children: React.ReactNode }) {
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  const pendingIdsRef = useRef<Map<string, boolean>>(new Map());
  const idsRequestRef = useRef<Promise<LikedIndexItem[]> | null>(null);
  const idsUpdatesRef = useRef<Map<string, boolean> | null>(null);
  const mountedRef = useRef(false);

  const [likedIndexCache] = useState(() =>
    createLikedIndexCache(() =>
      invoke<LikedIndexItem[]>("get_liked_track_index")
    )
  );


  const [likedTracksRevision, setLikedTracksRevision] = useState(0);

  const loadLikedIndex = useCallback((): Promise<LikedIndexItem[]> => {
    if (idsRequestRef.current) return idsRequestRef.current;

    const updates = new Map<string, boolean>();
    idsUpdatesRef.current = updates;

    const request = likedIndexCache.load()
      .then((items) => {
        if (!mountedRef.current || idsUpdatesRef.current !== updates) {
          return items;
        }

        const next = new Set(items.map((item) => item.id));

        for (const [id, liked] of updates) {
          if (liked) next.add(id);
          else next.delete(id);
        }

        for (const [id, liked] of pendingIdsRef.current) {
          if (liked) next.add(id);
          else next.delete(id);
        }

        setLikedIds(next);
        return items;
      })
      .finally(() => {
        if (idsRequestRef.current === request) {
          idsRequestRef.current = null;
        }

        if (idsUpdatesRef.current === updates) {
          idsUpdatesRef.current = null;
        }
      });

    idsRequestRef.current = request;
    return request;
  }, [likedIndexCache]);

  const loadLikedTracks = useCallback(async (): Promise<void> => {
    try {
      await loadLikedIndex();
    } catch {
      if (mountedRef.current) {
        console.error("Failed to load liked track IDs");
      }
    }
  }, [loadLikedIndex]);

  const [likedPagesStore] = useState(() =>
    createLikedPagesStore(
      loadLikedIndex,
      likedIndexCache.read,
      (items) => invoke<Track[]>("get_liked_track_batch", { items }),
      () => mountedRef.current
    )
  );

  const [likedTracksCache] = useState(() =>
    createLikedTracksCache(async () => {
      const pages = await likedPagesStore.open();

      const result = await pages.all();
      likedPagesStore.release(pages);

      return result.tracks;
    })
  );

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      void loadLikedTracks().then(() => {
        if (cancelled || !mountedRef.current) return;
        void likedPagesStore.open()
          .then((pages) => {
            if (cancelled || !mountedRef.current) return;
            return pages.first();
          })
          .catch(() => {});
      });
    });

    return () => {
      cancelled = true;
      mountedRef.current = false;
      likedPagesStore.invalidate();
    };
  }, [loadLikedTracks, likedPagesStore]);

  const isLiked = (trackId: string): boolean => {
    return likedIds.has(String(trackId));
  };

  const toggleLike = async (trackId: string): Promise<void> => {
    const id = String(trackId);
    if (pendingIdsRef.current.has(id)) return;
    const wasLiked = likedIds.has(id);
    pendingIdsRef.current.set(id, !wasLiked);

    setLikedIds(prev => {
      const next = new Set(prev);
      if (wasLiked) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

    try {
      const nowLiked = await invoke<boolean>('toggle_like_track', { trackId: id, liked: !wasLiked });

      if (!mountedRef.current) return;

      idsUpdatesRef.current?.set(id, nowLiked);

      if (nowLiked !== wasLiked) {
        likedPagesStore.invalidate();

        if (nowLiked) {
          likedIndexCache.invalidate();
          likedTracksCache.invalidate();
          setLikedTracksRevision((value) => value + 1);
        } else {
          likedIndexCache.remove(id);
          likedTracksCache.remove(id);
          setLikedTracksRevision((value) => value + 1);
        }
        void likedPagesStore.open()
          .then((pages) => {
            if (!mountedRef.current) return;
            return pages.first();
          })
          .catch(() => {});
      }

      setLikedIds(prev => {
        const next = new Set(prev);
        if (nowLiked) {
          next.add(id);
        } else {
          next.delete(id);
        }
        return next;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      idsUpdatesRef.current?.set(id, wasLiked);
      console.error('Failed to toggle like:', err);
      setLikedIds(prev => {
        const next = new Set(prev);
        if (wasLiked) {
          next.add(id);
        } else {
          next.delete(id);
        }
        return next;
      });
    } finally {
      pendingIdsRef.current.delete(id);
    }
  };

  return (
    <LikesContext.Provider value={{
      likedIds,
      isLiked,
      toggleLike,
      loadLikedTracks,
      likedTracksCache,
      likedPagesStore,
      likedTracksRevision,
    }}>
    {children}
    </LikesContext.Provider>
  );
}

export function useLikes() {
  const context = useContext(LikesContext);
  if (!context) {
    throw new Error('useLikes must be used within LikesProvider');
  }
  return context;
}
