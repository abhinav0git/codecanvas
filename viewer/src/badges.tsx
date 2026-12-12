import { useStore, ViewportPortal } from "@xyflow/react";
import { memo, type CSSProperties } from "react";
import type { Rect } from "./types";

export type Badge = { id: string; n: number; rect: Rect; current?: boolean };

/**
 * Numbers pinned to the top-left corner of cards: the order in which the traced function runs them, or the step of a
 * flow. They keep a readable size on screen at any zoom.
 */
export const StepBadges = memo(function StepBadges({ badges }: { badges: Badge[] }) {
  // half steps of 1/zoom, like the folder labels: a few restyles per zoom gesture
  const k = useStore((s) => Math.max(1, Math.round(1.4 / s.transform[2]) / 2));
  if (!badges.length) return null;
  return (
    <ViewportPortal>
      <div className="step-badges" style={{ "--k": k } as CSSProperties}>
        {badges.map((b) => (
          <div
            key={b.id}
            className={`step-badge${b.current ? " current" : ""}`}
            style={{ transform: `translate(${b.rect.x}px, ${b.rect.y}px)` }}
          >
            {b.n}
          </div>
        ))}
      </div>
    </ViewportPortal>
  );
});
