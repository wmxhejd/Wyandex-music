export interface Track {
  id: string;
  title: string;
  artists: Artist[];
  coverUri?: string;
  durationMs: number;
  albumId?: string;
}

export interface Artist {
  id: number;
  name: string;
}

export interface Playlist {
  kind: number;
  title: string;
  trackCount: number;
  cover?: {
    uri?: string;
    itemsUri?: string[];
    dir?: string;
  };
  ogImage?: string;
}

export interface AccountInfo {
  account: {
    uid: number;
    login: string;
    displayName?: string;
  };
}

export interface HistoryBlock {
  contextType: string;
  contextTitle: string;
  contextCover?: string | null;
  contextId?: string | null;
  tracks: Track[];
}

export interface HistoryDay {
  date: string;
  blocks: HistoryBlock[];
}
