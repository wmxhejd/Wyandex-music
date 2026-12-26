import { createContext, useContext } from "react";
import { Track } from "../types";

export interface TrackActionsContextValue {
  playNext: (track: Track) => void;
  addToQueue: (track: Track) => void;
  startTrackWave: (track: Track) => void;
  openTrackMenu: (track: Track, x: number, y: number) => void;
  openQueue: () => void;
  openArtist: (artistId: number) => void;
}

const noop = () => {};

const TrackActionsContext = createContext<TrackActionsContextValue>({
  playNext: noop,
  addToQueue: noop,
  startTrackWave: noop,
  openTrackMenu: noop,
  openQueue: noop,
  openArtist: noop,
});

export const TrackActionsProvider = TrackActionsContext.Provider;

export function useTrackActions(): TrackActionsContextValue {
  return useContext(TrackActionsContext);
}
