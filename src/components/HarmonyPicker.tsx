import { motion, useReducedMotion } from "framer-motion";
import { classifyHarmonyEffort } from "../engine/harmonies";
import { rybHueToHex } from "../engine/rybWheel";
import {
  HARMONY_LABELS,
  HARMONY_MOODS,
  type HarmonySuggestion,
  type HarmonyType,
} from "../types/contract";
import { RollingNumber } from "./RollingNumber";

export interface HarmonyPickerProps {
  harmonies: HarmonySuggestion[];
  selectedType: HarmonyType;
  onSelect: (type: HarmonyType) => void;
  isAnalyzing: boolean;
  disabled: boolean;
}

export function HarmonyPicker({
  harmonies,
  selectedType,
  onSelect,
  isAnalyzing,
  disabled,
}: HarmonyPickerProps) {
  const reducedMotion = useReducedMotion();

  return (
    <section aria-label="Harmony Suggestions" className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#a3a3a3]">
          Harmonies
        </h2>
        <span className="text-[10px] uppercase tracking-[0.06em] text-[#737373]">
          Match
        </span>
      </div>

      {isAnalyzing && (
        <div className="flex flex-col gap-1.5" aria-busy="true">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={`hsk-${idx}`}
              className="flex items-center justify-between rounded-[10px] border border-white/[0.06] bg-[#222222] px-3 py-2.5"
            >
              <div className="flex flex-col gap-1.5">
                <div className="h-2.5 w-24 rounded skeleton-pulse" />
                <div className="h-2 w-32 rounded skeleton-pulse" />
                <div className="flex items-center gap-1">
                  <div className="h-2.5 w-2.5 rounded-full skeleton-pulse" />
                  <div className="h-2.5 w-2.5 rounded-full skeleton-pulse" />
                  <div className="h-2.5 w-2.5 rounded-full skeleton-pulse" />
                </div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <div className="h-3.5 w-9 rounded skeleton-pulse" />
                <div className="h-2.5 w-16 rounded skeleton-pulse" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!isAnalyzing && harmonies.length === 0 && (
        <div className="rounded-[10px] border border-dashed border-white/[0.08] bg-[#1b1b1b] px-3 py-4 text-center">
          <p className="text-[11px] text-[#737373]">
            Harmony options appear after swatch analysis.
          </p>
        </div>
      )}

      {!isAnalyzing && harmonies.length > 0 && (
        <div
          className="flex flex-col gap-1.5"
          role="radiogroup"
          aria-label="Color Harmony"
        >
          {harmonies.map((h, index) => {
            const isActive = h.type === selectedType;
            const isClosest = index === 0;
            const effort = classifyHarmonyEffort(h.score);
            const matchPct =
              h.matchPct ??
              Math.round(Math.max(0, Math.min(100, 100 - h.score * 1.4)));
            const missingAnchors = h.missingAnchors ?? [];
            const missingIndices = new Set(
              missingAnchors.map((m) => m.anchorIndex)
            );
            const missingTooltip =
              missingAnchors.length > 0
                ? `Missing: ${missingAnchors.map((m) => m.hueName).join(", ")}`
                : undefined;

            return (
              <button
                key={h.type}
                type="button"
                role="radio"
                aria-checked={isActive}
                disabled={disabled}
                title={missingTooltip}
                onClick={() => onSelect(h.type)}
                className={`relative flex min-h-[54px] w-full items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left transition-colors duration-150 active:scale-[0.985] ${
                  disabled
                    ? "cursor-not-allowed border-white/[0.05] bg-[#1e1e1e] opacity-45"
                    : isActive
                      ? "border-white/[0.2] text-[#e5e5e5]"
                      : "border-white/[0.07] bg-[#222222] text-[#d4d4d4] hover:border-white/[0.13] hover:bg-[#272727]"
                }`}
              >
                {/* Shared element active highlight indicator (neutral luminance only) */}
                {isActive && !disabled && (
                  <motion.span
                    layoutId="active-harmony-indicator"
                    transition={
                      reducedMotion
                        ? { duration: 0 }
                        : { type: "spring", stiffness: 460, damping: 36, mass: 0.7 }
                    }
                    className="pointer-events-none absolute inset-0 rounded-[9px] bg-[#303030] shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_1px_3px_rgba(0,0,0,0.28)]"
                    aria-hidden="true"
                  >
                    <span className="absolute inset-y-2 left-0 w-[2.5px] rounded-full bg-[#e5e5e5]" />
                  </motion.span>
                )}

                <div className="relative z-10 flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] font-medium leading-none">
                      {HARMONY_LABELS[h.type]}
                    </span>
                    {isClosest && !disabled && (
                      <span className="rounded-[4px] border border-white/[0.18] bg-[#e5e5e5] px-1.5 py-[2px] text-[9px] font-semibold uppercase tracking-[0.06em] leading-none text-[#141414]">
                        Closest
                      </span>
                    )}
                  </div>

                  <p
                    className={`truncate text-[10px] leading-snug ${
                      isActive ? "text-[#b3b3b3]" : "text-[#8a8a8a]"
                    }`}
                  >
                    {HARMONY_MOODS[h.type]}
                  </p>

                  {/* Mini RYB anchor dots + compact missing indicator */}
                  <div className="flex items-center gap-1.5">
                    <div className="flex items-center gap-1" aria-hidden="true">
                      {h.anchorRybHues.map((hue, i) => {
                        const isMissing = missingIndices.has(i);
                        return (
                          <span
                            key={i}
                            className={`h-2.5 w-2.5 rounded-full ${
                              isMissing
                                ? "border border-dashed border-[#e5e5e5]/75 bg-transparent"
                                : "border border-black/40"
                            }`}
                            style={
                              isMissing
                                ? undefined
                                : { backgroundColor: rybHueToHex(hue, 0.72, 0.54) }
                            }
                          />
                        );
                      })}
                    </div>
                    {missingAnchors.length > 0 && (
                      <span
                        className="text-[9.5px] leading-none text-[#9a9a9a] tabular-nums-data"
                        title={missingTooltip}
                      >
                        {missingAnchors.length} missing
                      </span>
                    )}
                  </div>
                </div>

                <div className="relative z-10 flex shrink-0 flex-col items-end gap-0.5 pl-1">
                  <span
                    className={`text-[13px] font-semibold leading-none tabular-nums-data ${
                      isActive ? "text-[#f5f5f5]" : "text-[#e0e0e0]"
                    }`}
                  >
                    <RollingNumber value={matchPct} precision={0} suffix="%" />
                  </span>
                  <span
                    className={`whitespace-nowrap text-[9.5px] leading-tight tabular-nums-data ${
                      isActive ? "text-[#a3a3a3]" : "text-[#7d7d7d]"
                    }`}
                  >
                    {effort} · <RollingNumber value={h.score} precision={1} suffix="°" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
