export function attachWheelSliders(): () => void {
  const stepInput = (input: HTMLInputElement, deltaY: number) => {
    if (input.disabled) return;
    const min = input.min !== "" ? parseFloat(input.min) : 0;
    const max = input.max !== "" ? parseFloat(input.max) : 100;
    const rawStep = input.step && input.step !== "any" ? parseFloat(input.step) : 1;
    const span = max - min;
    const step = span >= 50 && rawStep === 1 ? 5 : rawStep;
    const cur = parseFloat(input.value || "0");
    const dir = deltaY < 0 ? 1 : -1;
    const rawNext = Math.max(min, Math.min(max, cur + dir * step));
    const decimals = (String(step).split(".")[1] || "").length;
    const next = decimals > 0 ? Number(rawNext.toFixed(decimals)) : Math.round(rawNext);
    if (next === cur) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const onWheel = (e: WheelEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    let input: HTMLInputElement | null = null;
    if (target instanceof HTMLInputElement && target.type === "range") {
      input = target;
    } else {
      const wrap = target.closest("[data-wheel-range]");
      if (wrap) {
        input = wrap.querySelector("input[type='range']") as HTMLInputElement | null;
      }
    }
    if (!input) return;
    e.preventDefault();
    e.stopPropagation();
    stepInput(input, e.deltaY);
  };

  window.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => {
    window.removeEventListener("wheel", onWheel, { capture: true });
  };
}
