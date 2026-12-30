import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const HAVE_CURRENT_DATA = 2;
export const NETWORK_IDLE = 1;
export const NETWORK_LOADING = 2;
export const NETWORK_NO_SOURCE = 3;

type AudioEventPayload =
  | { type: "loaded"; trackId: string; gen: number; duration: number }
  | { type: "playing"; trackId: string; gen: number }
  | { type: "paused"; trackId: string; gen: number }
  | { type: "seeked"; trackId: string; gen: number; position: number }
  | { type: "timeUpdate"; trackId: string; gen: number; position: number; duration: number }
  | { type: "ended"; trackId: string; gen: number; position: number }
  | { type: "error"; trackId: string; gen: number; message: string };


type Listener = () => void;

export class RustAudioElement {
  dataset: Record<string, string | undefined> = {};
  preload = "auto";
  error: { message: string } | null = null;
  seeking = false;
  paused = true;
  ended = false;
  duration = 0;
  readyState = 0;
  networkState = NETWORK_NO_SOURCE;
  currentSrc = "";

  private _src = "";
  private _currentTime = 0;
  private _volume = 0.5;
  private _activeGen = 0;
  private _callSeq = 0;
  private _loaded = false;
  private _lastSeekAt = 0;
  private _listeners = new Map<string, Set<Listener>>();
  private _unlisten: UnlistenFn | null = null;
  private _listenPromise: Promise<void> | null = null;
  private _connectEpoch = 0;

  connect(): void {
    if (this._listenPromise || this._unlisten) return;
    const epoch = ++this._connectEpoch;
    const promise = listen<AudioEventPayload>("audio-event", (event) => {
      if (epoch !== this._connectEpoch) return;
      this.handleEngineEvent(event.payload);
    }).then((unlisten) => {
      if (epoch !== this._connectEpoch) {
        unlisten();
        return;
      }
      this._unlisten = unlisten;
      this._listenPromise = null;
    }).catch(() => {
      if (epoch === this._connectEpoch) {
        this._listenPromise = null;
      }
    });
    this._listenPromise = promise;
  }

  disconnect(): void {
    this._connectEpoch += 1;
    this._listenPromise = null;
    if (this._unlisten) {
      const fn = this._unlisten;
      this._unlisten = null;
      fn();
    }
  }

  get src(): string {
    return this._src;
  }

  set src(value: string) {
    this._src = value;
    this.currentSrc = value;
  }

  getAttribute(name: string): string | null {
    if (name === "src") {
      return this._src || null;
    }
    return null;
  }

  removeAttribute(name: string): void {
    if (name === "src") {
      this._callSeq += 1;
      this._src = "";
      this.currentSrc = "";
      this.dataset.trackId = undefined;
      this.readyState = 0;
      this.networkState = NETWORK_NO_SOURCE;
      this._loaded = false;
      this.paused = true;
      this.ended = false;
      this.seeking = false;
      this.error = null;
      this._currentTime = 0;
      this.duration = 0;
      void invoke("audio_stop").catch(() => {});
    }
  }

  get currentTime(): number {
    return this._currentTime;
  }

  set currentTime(value: number) {
    const target = Number.isFinite(value) && value >= 0 ? value : 0;
    this._currentTime = target;
    this._lastSeekAt = performance.now();
    this.ended = false;
    if (this._loaded) {
      this.seeking = true;
      void invoke("audio_seek", { positionSecs: target }).catch(() => {
        this.seeking = false;
      });
    }
  }

  get volume(): number {
    return this._volume;
  }

  set volume(value: number) {
    const clamped = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
    this._volume = clamped;
    void invoke("audio_set_volume", { volume: clamped }).catch(() => {});
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    const set = this._listeners.get(type);
    if (!set) return;
    set.delete(listener);
  }

  private emit(type: string): void {
    const set = this._listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn();
    }
  }

  async loadSource(url: string, trackId: string, autoplay: boolean): Promise<void> {
    this.connect();
    if (this._listenPromise) {
      await this._listenPromise;
    }
    const seq = ++this._callSeq;
    this._src = url;
    this.currentSrc = url;
    this.dataset.trackId = trackId;
    this.error = null;
    this.ended = false;
    this.seeking = false;
    this._currentTime = 0;
    this.duration = 0;
    this.readyState = 0;
    this.networkState = NETWORK_LOADING;
    this._loaded = false;
    this.paused = !autoplay;

    const gen = await invoke<number>("audio_load", {
      url,
      trackId,
      autoplay,
      volume: this._volume,
    });
    if (seq !== this._callSeq) return;
    if (gen > this._activeGen) {
      this._activeGen = gen;
    }
  }

  load(): void {
    if (!this._src) {
      void invoke("audio_stop").catch(() => {});
      return;
    }
    void this.loadSource(this._src, this.dataset.trackId || "", false).catch(() => {});
  }

  async play(): Promise<void> {
    if (!this._src) {
      throw new Error("No audio source");
    }
    this.ended = false;
    this.paused = false;
    await invoke("audio_play");
  }

  pause(): void {
    this.paused = true;
    void invoke("audio_pause").catch(() => {});
  }

  private handleEngineEvent(ev: AudioEventPayload): void {
    if (ev.gen < this._activeGen) return;
    if (this.dataset.trackId !== undefined && ev.trackId !== this.dataset.trackId) return;
    if (ev.gen > this._activeGen) {
      this._activeGen = ev.gen;
    }

    switch (ev.type) {
      case "loaded":
        this._loaded = true;
        this.readyState = HAVE_CURRENT_DATA;
        this.networkState = NETWORK_IDLE;
        this.duration = ev.duration > 0 ? ev.duration : 0;
        this._currentTime = 0;
        this.ended = false;
        this.error = null;
        this.emit("loadedmetadata");
        this.emit("canplay");
        break;
      case "playing":
        this.paused = false;
        this.ended = false;
        this.emit("play");
        this.emit("playing");
        break;
      case "paused":
        this.paused = true;
        this.emit("pause");
        break;
      case "seeked":
        this.seeking = false;
        this._currentTime = ev.position;
        this._lastSeekAt = performance.now();
        this.emit("seeked");
        break;
      case "timeUpdate":
        if (this.seeking || performance.now() - this._lastSeekAt < 120) return;
        this._currentTime = ev.position;
        if (ev.duration > 0) {
          this.duration = ev.duration;
        }
        this.emit("timeupdate");
        break;
      case "ended":
        this.paused = true;
        this.ended = true;
        this._currentTime = ev.position > 0 ? ev.position : this.duration;
        this.emit("ended");
        break;
      case "error":
        this.paused = true;
        this.networkState = NETWORK_NO_SOURCE;
        this.error = { message: ev.message };
        this.emit("error");
        break;
    }
  }
}
