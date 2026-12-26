export function attachSmoothScroll(el: HTMLElement | null): () => void {
  if (!el) return () => {};
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return () => {};
  }

  let target = el.scrollTop;
  let current = el.scrollTop;
  let rafId = 0;
  let running = false;

  const stop = () => {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    target = el.scrollTop;
    current = el.scrollTop;
  };

  const step = () => {
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (target > maxScroll) target = maxScroll;
    if (target < 0) target = 0;

    const diff = target - current;
    if (Math.abs(diff) < 0.45) {
      el.scrollTop = target;
      running = false;
      rafId = 0;
      return;
    }

    current += diff * 0.16;
    el.scrollTop = current;
    rafId = requestAnimationFrame(step);
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.deltaMode !== 0) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (el.scrollHeight <= el.clientHeight + 2) return;

    const node = e.target as HTMLElement | null;
    if (node && node !== el) {
      let cur: HTMLElement | null = node;
      while (cur && cur !== el) {
        const style = window.getComputedStyle(cur);
        const canScrollY =
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          cur.scrollHeight > cur.clientHeight + 2;
        if (canScrollY) {
          stop();
          return;
        }
        cur = cur.parentElement;
      }
    }

    e.preventDefault();
    if (!running) {
      current = el.scrollTop;
      target = el.scrollTop;
    }
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    target = Math.max(0, Math.min(maxScroll, target + e.deltaY * 1.15));
    if (!running) {
      running = true;
      rafId = requestAnimationFrame(step);
    }
  };

  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("pointerdown", stop, { passive: true });
  el.addEventListener("touchstart", stop, { passive: true });

  return () => {
    stop();
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("pointerdown", stop);
    el.removeEventListener("touchstart", stop);
  };
}
