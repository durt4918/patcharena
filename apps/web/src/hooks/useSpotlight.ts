import type { PointerEvent } from "react";

export interface SpotlightHandlers {
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: (event: PointerEvent<HTMLElement>) => void;
}

/**
 * Lightweight zero-rerender pointer-tracking handler that updates
 * `--mouse-x` and `--mouse-y` CSS variables on the hovered card.
 */
export function useSpotlight(): SpotlightHandlers {
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mouse-x", `${event.clientX - rect.left}px`);
    el.style.setProperty("--mouse-y", `${event.clientY - rect.top}px`);
    el.dataset.spotlight = "active";
  };

  const onPointerLeave = (event: PointerEvent<HTMLElement>) => {
    delete event.currentTarget.dataset.spotlight;
  };

  return { onPointerMove, onPointerLeave };
}
