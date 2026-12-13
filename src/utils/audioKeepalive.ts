let keepaliveCtx: AudioContext | null = null;
let keepaliveStarted = false;

export function ensureAudioKeepalive(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!keepaliveCtx) {
      keepaliveCtx = new AudioCtx();
    }

    if (keepaliveCtx.state === "suspended") {
      keepaliveCtx.resume().catch(() => {});
    }

    if (!keepaliveStarted) {
      keepaliveStarted = true;
      const gain = keepaliveCtx.createGain();
      gain.gain.value = 0;
      gain.connect(keepaliveCtx.destination);

      if (typeof keepaliveCtx.createConstantSource === "function") {
        const srcNode = keepaliveCtx.createConstantSource();
        srcNode.offset.value = 0;
        srcNode.connect(gain);
        srcNode.start();
      } else {
        const buffer = keepaliveCtx.createBuffer(1, keepaliveCtx.sampleRate, keepaliveCtx.sampleRate);
        const srcNode = keepaliveCtx.createBufferSource();
        srcNode.buffer = buffer;
        srcNode.loop = true;
        srcNode.connect(gain);
        srcNode.start();
      }
    }
  } catch {}
}

export function suspendAudioKeepalive(): void {
  try {
    if (keepaliveCtx && keepaliveCtx.state === "running") {
      keepaliveCtx.suspend().catch(() => {});
    }
  } catch {}
}
