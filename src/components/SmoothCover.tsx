import { useEffect, useRef, useState } from "react";

interface SmoothCoverProps {
  src: string;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  fetchPriority?: "high" | "low" | "auto";
}

export default function SmoothCover({
  src,
  alt,
  className = "w-full h-full object-cover",
  style,
  fetchPriority,
}: SmoothCoverProps) {
  const [slots, setSlots] = useState<[string | null, string | null]>([src, null]);
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const activeSlotRef = useRef<0 | 1>(0);
  const slotsRef = useRef<[string | null, string | null]>([src, null]);
  const targetRef = useRef<string>(src);
  const imgRefs = useRef<[HTMLImageElement | null, HTMLImageElement | null]>([null, null]);

  useEffect(() => {
    targetRef.current = src;
    const cur = activeSlotRef.current;
    if (slotsRef.current[cur] === src) return;

    const other: 0 | 1 = cur === 0 ? 1 : 0;
    const otherImg = imgRefs.current[other];
    if (slotsRef.current[other] === src && otherImg && otherImg.complete && otherImg.naturalWidth > 0) {
      activeSlotRef.current = other;
      setActiveSlot(other);
      return;
    }

    const nextSlots: [string | null, string | null] = [slotsRef.current[0], slotsRef.current[1]];
    nextSlots[other] = src;
    slotsRef.current = nextSlots;
    setSlots(nextSlots);
  }, [src]);

  const handleLoad = (slot: 0 | 1, loadedSrc: string) => {
    if (targetRef.current !== loadedSrc) return;
    if (activeSlotRef.current === slot) return;
    const el = imgRefs.current[slot];
    if (el && el.getAttribute("src") !== loadedSrc) return;
    activeSlotRef.current = slot;
    setActiveSlot(slot);
  };

  return (
    <div className="nx-smooth-cover absolute inset-0 pointer-events-none">
      {([0, 1] as const).map((slot) => {
        const slotSrc = slots[slot];
        if (!slotSrc) return null;
        const isActive = activeSlot === slot;
        return (
          <img
            key={slot}
            ref={(el) => {
              imgRefs.current[slot] = el;
            }}
            src={slotSrc}
            alt={alt}
            decoding="async"
            loading="eager"
            fetchPriority={fetchPriority}
            onLoad={() => handleLoad(slot, slotSrc)}
            className={`${className} absolute inset-0 ${isActive ? "opacity-100" : "opacity-0"}`}
            style={style}
          />
        );
      })}
    </div>
  );
}
