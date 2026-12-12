import { useStore, ViewportPortal } from "@xyflow/react";
import { memo, type CSSProperties } from "react";
import type { Rect } from "./types";

export type Badge = { id: string; n: number; rect: Rect; current?: boolean };

export const StepBadges = memo(function StepBadges({ badges }: { badges: Badge[] }) {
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
