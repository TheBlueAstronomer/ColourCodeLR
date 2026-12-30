import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { Lock } from "lucide-react";
import { fromRybHue, rybHueToHex, toRybHue } from "../engine/rybWheel";
import {
  getHueName,
  hslToRgb,
  normalizeHue,
  rgbToHex,
  shortestAngularDelta,
} from "../engine/colorSpace";
import type {
  ExtractedSwatch,
  HarmonySuggestion,
  MissingAnchor,
  MissingRefHue,
  ToneSample,
  WheelMode,
} from "../types/contract";

export interface ColorWheelProps {
  swatches: ExtractedSwatch[];
  harmony: HarmonySuggestion | null;
  strength: number;
  isAnalyzing: boolean;
  isDraggingStrength: boolean;
  focusedSwatchId: string | null;
  onFocusSwatch: (id: string | null) => void;
  wheelMode?: WheelMode;
  onWheelModeChange?: (mode: WheelMode) => void;
  pureHue?: boolean;
  onPureHueChange?: (pureHue: boolean) => void;
  onRotateHarmony?: (deg: number) => void;
  isRotationOverridden?: boolean;
  onResetRotation?: () => void;
  toneSamples?: ToneSample[];
  showToneTints?: boolean;
  onShowToneTintsChange?: (show: boolean) => void;
  referenceSwatches?: ExtractedSwatch[];
  referenceActive?: boolean;
  referenceLabel?: string;
  referenceAnchorsRyb?: number[];
  referenceAnchorsStd?: number[];
  referenceModeActive?: boolean;
  lockedPaletteLabel?: string | null;
  missingRefHues?: MissingRefHue[];
}

const SIZE = 204;
const CENTER = SIZE / 2;
const RING_OUTER_R = 92;
const RING_INNER_R = 76;
const RING_MID_R = (RING_OUTER_R + RING_INNER_R) / 2;
const MAX_DOT_R = 67;
const MIN_DOT_R = 22;
const PURE_HUE_R = MAX_DOT_R - 4;
const TONE_PURE_HUE_R = MAX_DOT_R + 1;
const TONE_NEUTRAL_R = 14;
const ACHROMATIC_CHROMA_THRESHOLD = 0.015;
const RING_SEGMENTS = 90;

const NEUTRAL_TONE_ANGLES: Record<ToneSample["id"], number> = {
  shadow: 180,
  midtone: 300,
  highlight: 60,
};

const DEG_TO_RAD = Math.PI / 180;

function polarToCartesian(angleDeg: number, radius: number): { x: number; y: number } {
  // 0 deg at top (12 o'clock), clockwise
  const rad = (angleDeg - 90) * DEG_TO_RAD;
  return {
    x: CENTER + radius * Math.cos(rad),
    y: CENTER + radius * Math.sin(rad),
  };
}

function pointerToWheelDeg(
  clientX: number,
  clientY: number,
  svgEl: SVGSVGElement
): number {
  const rect = svgEl.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const deg = (Math.atan2(clientY - cy, clientX - cx) * 180) / Math.PI + 90;
  return normalizeHue(deg);
}

function describeArc(
  startDeg: number,
  endDeg: number,
  radius: number
): string {
  const delta = shortestAngularDelta(startDeg, endDeg);
  if (Math.abs(delta) < 0.35) {
    return "";
  }
  const start = polarToCartesian(startDeg, radius);
  const end = polarToCartesian(startDeg + delta, radius);
  const largeArc = Math.abs(delta) > 180 ? 1 : 0;
  const sweep = delta >= 0 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} ${sweep} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function describeRingSegment(
  startDeg: number,
  endDeg: number,
  innerR: number,
  outerR: number
): string {
  const p1 = polarToCartesian(startDeg, outerR);
  const p2 = polarToCartesian(endDeg, outerR);
  const p3 = polarToCartesian(endDeg, innerR);
  const p4 = polarToCartesian(startDeg, innerR);
  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 0 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function contrastInk(rgb: [number, number, number]): string {
  // Perceived luminance check so numbered dot labels are always legible
  const luma = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return luma > 142 ? "#141414" : "#f5f5f5";
}

function pureHueRgb(angleDeg: number, mode: WheelMode): [number, number, number] {
  const stdHue = mode === "rgb" ? normalizeHue(angleDeg) : fromRybHue(angleDeg);
  return hslToRgb(stdHue, 0.9, 0.54);
}

function neutralGrayRgb(oklchL: number): [number, number, number] {
  const lum = Math.min(0.84, Math.max(0.22, oklchL));
  return hslToRgb(0, 0, lum);
}

const RYB_CARDINAL_LABELS: Array<{ label: string; deg: number }> = [
  { label: "R", deg: 0 },
  { label: "O", deg: 60 },
  { label: "Y", deg: 120 },
  { label: "G", deg: 180 },
  { label: "B", deg: 240 },
  { label: "V", deg: 300 },
];

const RGB_CARDINAL_LABELS: Array<{ label: string; deg: number }> = [
  { label: "R", deg: 0 },
  { label: "Y", deg: 60 },
  { label: "G", deg: 120 },
  { label: "C", deg: 180 },
  { label: "B", deg: 240 },
  { label: "M", deg: 300 },
];

interface AnimatedWheelState {
  anchors: number[];
  targets: Record<string, number>;
}

/**
 * Smoothly interpolates angular positions along the shortest circular arc
 * so dots & harmony spokes sweep around the wheel rather than cutting across the center.
 */
function useCircularSpringAngles(
  targetAnchors: number[],
  targetMap: Record<string, number>,
  instant: boolean
): AnimatedWheelState {
  const [state, setState] = useState<AnimatedWheelState>(() => ({
    anchors: targetAnchors,
    targets: targetMap,
  }));

  const currentRef = useRef<AnimatedWheelState>({
    anchors: targetAnchors,
    targets: targetMap,
  });
  const velocityAnchorsRef = useRef<number[]>([]);
  const velocityTargetsRef = useRef<Record<string, number>>({});
  const goalRef = useRef<AnimatedWheelState>({
    anchors: targetAnchors,
    targets: targetMap,
  });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    goalRef.current = { anchors: targetAnchors, targets: targetMap };

    if (instant) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      currentRef.current = { anchors: [...targetAnchors], targets: { ...targetMap } };
      velocityAnchorsRef.current = targetAnchors.map(() => 0);
      velocityTargetsRef.current = {};
      setState(currentRef.current);
      return;
    }

    // Reconcile anchor array length cleanly (align new anchors to nearest existing)
    if (currentRef.current.anchors.length !== targetAnchors.length) {
      const prev = currentRef.current.anchors;
      currentRef.current = {
        ...currentRef.current,
        anchors: targetAnchors.map((goal, idx) => {
          if (prev.length === 0) return goal;
          return prev[idx % prev.length];
        }),
      };
      velocityAnchorsRef.current = targetAnchors.map(() => 0);
    }

    // Ensure new swatch ids start at their goal (no flying in from 0 deg)
    const nextTargets = { ...currentRef.current.targets };
    for (const [id, angle] of Object.entries(targetMap)) {
      if (nextTargets[id] === undefined) {
        nextTargets[id] = angle;
      }
    }
    currentRef.current.targets = nextTargets;

    if (rafRef.current !== null) {
      return; // Existing RAF loop smoothly picks up updated goalRef (interruptible!)
    }

    let lastTime = performance.now();
    const stiffness = 240;
    const damping = 26;

    const step = (now: number) => {
      const dt = Math.min(0.032, (now - lastTime) / 1000);
      lastTime = now;

      const cur = currentRef.current;
      const goal = goalRef.current;
      let moving = false;

      const updatedAnchors = goal.anchors.map((g, i) => {
        const c = cur.anchors[i] ?? g;
        const delta = shortestAngularDelta(c, g);
        let v = velocityAnchorsRef.current[i] ?? 0;
        const accel = delta * stiffness - v * damping;
        v += accel * dt;
        const next = normalizeHue(c + v * dt);
        velocityAnchorsRef.current[i] = v;

        if (Math.abs(delta) > 0.12 || Math.abs(v) > 0.35) {
          moving = true;
          return next;
        }
        velocityAnchorsRef.current[i] = 0;
        return g;
      });

      const updatedTargets: Record<string, number> = {};
      for (const [id, g] of Object.entries(goal.targets)) {
        const c = cur.targets[id] ?? g;
        const delta = shortestAngularDelta(c, g);
        let v = velocityTargetsRef.current[id] ?? 0;
        const accel = delta * stiffness - v * damping;
        v += accel * dt;
        const next = normalizeHue(c + v * dt);
        velocityTargetsRef.current[id] = v;

        if (Math.abs(delta) > 0.12 || Math.abs(v) > 0.35) {
          moving = true;
          updatedTargets[id] = next;
        } else {
          velocityTargetsRef.current[id] = 0;
          updatedTargets[id] = g;
        }
      }

      currentRef.current = { anchors: updatedAnchors, targets: updatedTargets };
      setState(currentRef.current);

      if (moving) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(step);
  }, [targetAnchors, targetMap, instant]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  return state;
}

interface RotationDragState {
  pointerId: number;
  startPointerDeg: number;
  startBaseDeg: number;
  lastEmittedDeg: number;
}

export function ColorWheel({
  swatches,
  harmony,
  strength,
  isAnalyzing,
  isDraggingStrength,
  focusedSwatchId,
  onFocusSwatch,
  wheelMode,
  onWheelModeChange,
  pureHue,
  onPureHueChange,
  onRotateHarmony,
  isRotationOverridden = false,
  onResetRotation,
  toneSamples,
  showToneTints,
  onShowToneTintsChange,
  referenceSwatches,
  referenceActive = false,
  referenceLabel,
  referenceAnchorsRyb,
  referenceAnchorsStd,
  referenceModeActive = false,
  lockedPaletteLabel = null,
  missingRefHues,
}: ColorWheelProps) {
  const reducedMotion = useReducedMotion();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<RotationDragState | null>(null);

  const [internalWheelMode, setInternalWheelMode] = useState<WheelMode>("ryb");
  const activeWheelMode = wheelMode ?? internalWheelMode;

  const [internalPureHue, setInternalPureHue] = useState(false);
  const effectivePureHue = pureHue ?? internalPureHue;

  const [internalShowTones, setInternalShowTones] = useState<boolean>(
    showToneTints ?? true
  );
  useEffect(() => {
    if (showToneTints !== undefined) {
      setInternalShowTones(showToneTints);
    }
  }, [showToneTints]);
  const effectiveShowTones =
    onShowToneTintsChange && showToneTints !== undefined
      ? showToneTints
      : internalShowTones;

  const [isDraggingRotation, setIsDraggingRotation] = useState(false);

  const handleWheelModeChange = (mode: WheelMode) => {
    if (wheelMode === undefined) {
      setInternalWheelMode(mode);
    }
    onWheelModeChange?.(mode);
  };

  const handleTogglePureHue = () => {
    const next = !effectivePureHue;
    if (pureHue === undefined) {
      setInternalPureHue(next);
    }
    onPureHueChange?.(next);
  };

  const handleToggleTones = () => {
    const next = !effectiveShowTones;
    setInternalShowTones(next);
    onShowToneTintsChange?.(next);
  };

  const ringSegments = useMemo(() => {
    const step = 360 / RING_SEGMENTS;
    return Array.from({ length: RING_SEGMENTS }, (_, i) => {
      const start = i * step - 0.35; // tiny overlap avoids hairline seams
      const end = (i + 1) * step + 0.35;
      const mid = (i + 0.5) * step;
      return {
        key: i,
        d: describeRingSegment(start, end, RING_INNER_R, RING_OUTER_R),
        fill:
          activeWheelMode === "rgb"
            ? rgbToHex(hslToRgb(mid, 0.74, 0.52))
            : rybHueToHex(mid, 0.72, 0.52),
      };
    });
  }, [activeWheelMode]);

  const cardinalLabels =
    activeWheelMode === "rgb" ? RGB_CARDINAL_LABELS : RYB_CARDINAL_LABELS;

  const shiftMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!harmony) return map;
    for (const s of harmony.shifts) {
      map.set(s.swatchId, s.deltaHueDeg);
    }
    return map;
  }, [harmony]);

  const hasLockedPalette = Boolean(lockedPaletteLabel);
  const isRotationDisabled = Boolean(referenceModeActive || hasLockedPalette);

  const activeRefAnchors = useMemo(() => {
    if (!isRotationDisabled) return [];
    if (activeWheelMode === "rgb") {
      if (referenceAnchorsStd && referenceAnchorsStd.length > 0) {
        return referenceAnchorsStd;
      }
      if (referenceAnchorsRyb && referenceAnchorsRyb.length > 0) {
        return referenceAnchorsRyb.map((h) => fromRybHue(h));
      }
      return [];
    }
    if (referenceAnchorsRyb && referenceAnchorsRyb.length > 0) {
      return referenceAnchorsRyb;
    }
    if (referenceAnchorsStd && referenceAnchorsStd.length > 0) {
      return referenceAnchorsStd.map((h) => toRybHue(h));
    }
    return [];
  }, [
    isRotationDisabled,
    activeWheelMode,
    referenceAnchorsRyb,
    referenceAnchorsStd,
  ]);

  const isTargetRingMode = Boolean(
    isRotationDisabled && activeRefAnchors.length > 0
  );

  const targetAnchors = useMemo(() => {
    if (isTargetRingMode) return activeRefAnchors;
    if (!harmony) return [];
    if (activeWheelMode === "rgb") {
      if (
        harmony.anchorStdHues &&
        harmony.anchorStdHues.length === harmony.anchorRybHues.length
      ) {
        return harmony.anchorStdHues;
      }
      return harmony.anchorRybHues.map((h) => fromRybHue(h));
    }
    return harmony.anchorRybHues;
  }, [isTargetRingMode, activeRefAnchors, harmony, activeWheelMode]);

  const missingByIndex = useMemo(() => {
    const map = new Map<number, MissingAnchor>();
    for (const m of harmony?.missingAnchors ?? []) {
      map.set(m.anchorIndex, m);
    }
    return map;
  }, [harmony?.missingAnchors]);

  // Compute target angles in active wheel space along the harmony shift direction scaled by strength
  const targetAnglesMap = useMemo(() => {
    const out: Record<string, number> = {};
    for (const sw of swatches) {
      const srcAngle = activeWheelMode === "rgb" ? sw.stdHue : sw.rybHue;
      const shift = harmony?.shifts.find((s) => s.swatchId === sw.id);
      if (!shift || sw.muted || sw.pinned) {
        out[sw.id] = srcAngle;
      } else {
        const destAngle =
          activeWheelMode === "rgb" ? shift.targetStdHue : shift.targetRybHue;
        const delta = shortestAngularDelta(srcAngle, destAngle);
        out[sw.id] = normalizeHue(srcAngle + delta * strength);
      }
    }
    return out;
  }, [swatches, harmony, strength, activeWheelMode]);

  const animated = useCircularSpringAngles(
    targetAnchors,
    targetAnglesMap,
    Boolean(reducedMotion || isDraggingStrength || isDraggingRotation)
  );

  const canRotate = Boolean(
    onRotateHarmony && harmony && !isAnalyzing && !isRotationDisabled
  );
  const currentBaseDeg = useMemo(() => {
    if (!harmony) return 0;
    if (activeWheelMode === "rgb") {
      return harmony.anchorStdHues?.[0] ?? fromRybHue(harmony.baseRotationRyb);
    }
    return harmony.baseRotationRyb;
  }, [harmony, activeWheelMode]);

  const handleRingPointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>) => {
      if (!canRotate || !onRotateHarmony || !svgRef.current || e.button !== 0) {
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      const startPointerDeg = pointerToWheelDeg(
        e.clientX,
        e.clientY,
        svgRef.current
      );
      const startBaseDeg = normalizeHue(currentBaseDeg);
      dragRef.current = {
        pointerId: e.pointerId,
        startPointerDeg,
        startBaseDeg,
        lastEmittedDeg: Math.round(startBaseDeg) % 360,
      };
      setIsDraggingRotation(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors in synthetic test environments
      }
    },
    [canRotate, onRotateHarmony, currentBaseDeg]
  );

  const handleRingPointerMove = useCallback(
    (e: React.PointerEvent<SVGGElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId || !svgRef.current || !onRotateHarmony) {
        return;
      }
      e.preventDefault();
      const curPointerDeg = pointerToWheelDeg(
        e.clientX,
        e.clientY,
        svgRef.current
      );
      const delta = shortestAngularDelta(drag.startPointerDeg, curPointerDeg);
      const nextDeg = Math.round(normalizeHue(drag.startBaseDeg + delta)) % 360;
      if (nextDeg !== drag.lastEmittedDeg) {
        drag.lastEmittedDeg = nextDeg;
        onRotateHarmony(nextDeg);
      }
    },
    [onRotateHarmony]
  );

  const finishRingDrag = useCallback((e: React.PointerEvent<SVGGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) {
      return;
    }
    dragRef.current = null;
    setIsDraggingRotation(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors when capture is already lost
      }
    }
  }, []);

  const hasFocus = focusedSwatchId !== null;
  const maxWeight = useMemo(
    () => Math.max(0.001, ...swatches.map((s) => s.weight)),
    [swatches]
  );
  const showReferenceMarkers = Boolean(
    referenceActive && referenceSwatches && referenceSwatches.length > 0
  );
  const missingAnchors = isTargetRingMode ? [] : (harmony?.missingAnchors ?? []);
  const activeMissingRefHues = useMemo(
    () => (missingRefHues && missingRefHues.length > 0 ? missingRefHues : []),
    [missingRefHues]
  );
  const targetSourceLabel =
    hasLockedPalette && lockedPaletteLabel
      ? lockedPaletteLabel
      : referenceLabel
        ? referenceLabel
        : "ref";
  const hasToneSamples = Boolean(toneSamples && toneSamples.length > 0);
  const opacityTransition = reducedMotion ? "none" : "opacity 150ms ease";

  return (
    <div className="flex flex-col items-center">
      {/* Compact neutral wheel controls */}
      <div className="mb-2 flex flex-wrap items-center justify-center gap-1.5">
        <div
          className="inline-flex items-center rounded-full border border-white/[0.08] bg-[#191919] p-[2px]"
          role="radiogroup"
          aria-label="Color wheel mode"
        >
          {(["ryb", "rgb"] as const).map((mode) => {
            const active = activeWheelMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleWheelModeChange(mode)}
                className={`rounded-full px-2 py-[2px] text-[10px] font-medium uppercase tracking-[0.05em] transition-colors ${
                  active
                    ? "bg-[#303030] text-[#e5e5e5] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                    : "text-[#8a8a8a] hover:text-[#d4d4d4]"
                }`}
              >
                {mode.toUpperCase()}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-pressed={effectivePureHue}
          onClick={handleTogglePureHue}
          title="Move dots to the outer ring with full chroma"
          className={`rounded-full border px-2 py-[3px] text-[10px] font-medium leading-none transition-colors ${
            effectivePureHue
              ? "border-white/[0.22] bg-[#303030] text-[#e5e5e5] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
              : "border-white/[0.08] bg-[#1e1e1e] text-[#9a9a9a] hover:border-white/[0.15] hover:text-[#d4d4d4]"
          }`}
        >
          Pure Hue
        </button>

        {hasToneSamples && (
          <button
            type="button"
            aria-pressed={effectiveShowTones}
            onClick={handleToggleTones}
            title="Show shadow, midtone, and highlight tint markers"
            className={`rounded-full border px-2 py-[3px] text-[10px] font-medium leading-none transition-colors ${
              effectiveShowTones
                ? "border-white/[0.22] bg-[#303030] text-[#e5e5e5] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                : "border-white/[0.08] bg-[#1e1e1e] text-[#9a9a9a] hover:border-white/[0.15] hover:text-[#d4d4d4]"
            }`}
          >
            Tones
          </button>
        )}

        {isRotationOverridden && onResetRotation && !isRotationDisabled && (
          <button
            type="button"
            onClick={onResetRotation}
            title="Reset harmony rotation to automatic fit"
            className="rounded-full border border-white/[0.16] bg-[#242424] px-2 py-[3px] text-[10px] font-medium leading-none text-[#d4d4d4] transition-colors hover:border-white/[0.28] hover:text-[#f5f5f5]"
          >
            Reset
          </button>
        )}
      </div>

      {hasLockedPalette && lockedPaletteLabel && (
        <div
          className="mb-1 inline-flex max-w-full items-center gap-1 rounded-full border border-white/[0.14] bg-[#242424] px-2 py-[2px] text-[9.5px] font-medium text-[#d4d4d4]"
          title={`Locked palette targets: ${lockedPaletteLabel}`}
        >
          <Lock className="h-2.5 w-2.5 shrink-0 text-[#a3a3a3]" strokeWidth={2} aria-hidden="true" />
          <span className="truncate">{lockedPaletteLabel}</span>
        </div>
      )}

      <div className="relative my-1.5 flex items-center justify-center">
        <svg
          ref={svgRef}
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="overflow-visible select-none"
          role="img"
          aria-label={
            activeWheelMode === "rgb"
              ? "RGB Color Harmony Wheel"
              : "RYB Color Harmony Wheel"
          }
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              onFocusSwatch(null);
            }
          }}
        >
          {/* Subtle inner darkroom grid */}
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RING_INNER_R - 1}
            fill="#191919"
            stroke="rgba(255,255,255,0.06)"
            strokeWidth={1}
          />
          <circle
            cx={CENTER}
            cy={CENTER}
            r={50}
            fill="none"
            stroke="rgba(255,255,255,0.045)"
            strokeWidth={1}
            strokeDasharray="2 4"
          />
          <circle
            cx={CENTER}
            cy={CENTER}
            r={26}
            fill="none"
            stroke="rgba(255,255,255,0.035)"
            strokeWidth={1}
          />

          {/* Interactive hue ring (draggable when onRotateHarmony is provided) */}
          <g
            onPointerDown={handleRingPointerDown}
            onPointerMove={handleRingPointerMove}
            onPointerUp={finishRingDrag}
            onPointerCancel={finishRingDrag}
            onLostPointerCapture={finishRingDrag}
            className={
              canRotate
                ? isDraggingRotation
                  ? "cursor-grabbing"
                  : "cursor-grab"
                : undefined
            }
            style={canRotate ? { touchAction: "none" } : undefined}
          >
            {canRotate && (
              <title>Drag hue ring to rotate harmony anchors</title>
            )}
            <g opacity={isAnalyzing ? 0.45 : 0.92}>
              {ringSegments.map((seg) => (
                <path key={seg.key} d={seg.d} fill={seg.fill} />
              ))}
            </g>
            {/* Transparent ring stroke widens grab area slightly without invading swatch dots */}
            {canRotate && (
              <circle
                cx={CENTER}
                cy={CENTER}
                r={RING_MID_R + 1}
                fill="none"
                stroke="transparent"
                strokeWidth={RING_OUTER_R - RING_INNER_R + 6}
              />
            )}
          </g>

          {/* Crisp neutral inner/outer ring hairlines */}
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RING_OUTER_R}
            fill="none"
            stroke={
              isDraggingRotation
                ? "rgba(245,245,245,0.34)"
                : "rgba(255,255,255,0.12)"
            }
            strokeWidth={1}
            className="pointer-events-none"
          />
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RING_INNER_R}
            fill="none"
            stroke="rgba(15,15,15,0.65)"
            strokeWidth={1}
            className="pointer-events-none"
          />

          {/* Subtle cardinal labels */}
          {cardinalLabels.map(({ label, deg }) => {
            const pInner = polarToCartesian(deg, RING_OUTER_R + 1);
            const pOuter = polarToCartesian(deg, RING_OUTER_R + 4);
            const pText = polarToCartesian(deg, RING_OUTER_R + 11.5);
            return (
              <g key={`${activeWheelMode}-${label}`} opacity={0.46} className="pointer-events-none">
                <line
                  x1={pInner.x}
                  y1={pInner.y}
                  x2={pOuter.x}
                  y2={pOuter.y}
                  stroke="#e5e5e5"
                  strokeWidth={1}
                />
                <text
                  x={pText.x}
                  y={pText.y}
                  fill="#a3a3a3"
                  fontSize="7.5"
                  fontWeight={500}
                  textAnchor="middle"
                  dominantBaseline="central"
                  style={{ letterSpacing: "0.06em" }}
                >
                  {label}
                </text>
              </g>
            );
          })}

          {/* Harmony anchor radial lines & markers (replaced cleanly by hollow target rings in Reference / Locked Palette mode) */}
          {!isAnalyzing &&
            !isTargetRingMode &&
            animated.anchors.map((angle, idx) => {
              const pEnd = polarToCartesian(angle, RING_INNER_R - 1);
              const pTick = polarToCartesian(angle, RING_MID_R);
              const missing = missingByIndex.get(idx);
              const anchorOpacity = hasFocus
                ? missing
                  ? 0.28
                  : 0.35
                : isDraggingRotation
                  ? 0.96
                  : missing
                    ? 0.88
                    : 0.72;

              return (
                <g
                  key={idx}
                  opacity={anchorOpacity}
                  onPointerDown={handleRingPointerDown}
                  onPointerMove={handleRingPointerMove}
                  onPointerUp={finishRingDrag}
                  onPointerCancel={finishRingDrag}
                  onLostPointerCapture={finishRingDrag}
                  className={
                    canRotate
                      ? isDraggingRotation
                        ? "cursor-grabbing"
                        : "cursor-grab"
                      : undefined
                  }
                  style={canRotate ? { touchAction: "none" } : undefined}
                >
                  {missing ? (
                    <title>
                      {`Missing: ${missing.hueName}. Add with a local mask.`}
                    </title>
                  ) : canRotate ? (
                    <title>Drag anchor to rotate harmony</title>
                  ) : null}

                  <line
                    x1={CENTER}
                    y1={CENTER}
                    x2={pEnd.x}
                    y2={pEnd.y}
                    stroke={
                      missing
                        ? "rgba(229,229,229,0.22)"
                        : isDraggingRotation
                          ? "rgba(245,245,245,0.52)"
                          : "rgba(229,229,229,0.34)"
                    }
                    strokeWidth={1}
                    strokeDasharray={missing ? "2 4" : "3 3"}
                  />

                  {canRotate && (
                    <circle
                      cx={pTick.x}
                      cy={pTick.y}
                      r={11}
                      fill="transparent"
                    />
                  )}

                  {missing ? (
                    <circle
                      cx={pTick.x}
                      cy={pTick.y}
                      r={5.2}
                      fill="rgba(25,25,25,0.68)"
                      stroke="#f0f0f0"
                      strokeWidth={1.35}
                      strokeDasharray="2.3 1.8"
                    />
                  ) : (
                    <circle
                      cx={pTick.x}
                      cy={pTick.y}
                      r={isDraggingRotation ? 3.8 : 3.2}
                      fill="#181818"
                      stroke="#e5e5e5"
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              );
            })}

          {/* Reference / Locked Palette hollow target rings (replaces harmony spokes cleanly) */}
          {!isAnalyzing &&
            isTargetRingMode &&
            animated.anchors.map((angle, idx) => {
              const pRing = polarToCartesian(angle, RING_MID_R);
              const pInnerEdge = polarToCartesian(angle, RING_INNER_R - 1);
              const pNotch = polarToCartesian(angle, RING_INNER_R - 5);
              const stdHue =
                activeWheelMode === "rgb"
                  ? normalizeHue(angle)
                  : fromRybHue(angle);
              const hueName = getHueName(stdHue).toLowerCase();
              const ringOpacity = hasFocus ? 0.36 : 0.96;

              return (
                <g
                  key={`ref-anchor-${idx}`}
                  opacity={ringOpacity}
                  style={{ transition: opacityTransition }}
                >
                  <title>{`Target: ${hueName} (${targetSourceLabel})`}</title>
                  {/* Hit ring so hover tooltip is easy to reach */}
                  <circle cx={pRing.x} cy={pRing.y} r={10} fill="transparent" />
                  {/* Subtle inward tick pinpointing exact pull angle */}
                  <line
                    x1={pInnerEdge.x}
                    y1={pInnerEdge.y}
                    x2={pNotch.x}
                    y2={pNotch.y}
                    stroke="#e5e5e5"
                    strokeWidth={1.2}
                    strokeOpacity={0.68}
                    strokeLinecap="round"
                  />
                  {/* Dark contrast under-ring so hollow target rings stay crisp on bright hues */}
                  <circle
                    cx={pRing.x}
                    cy={pRing.y}
                    r={6.4}
                    fill="none"
                    stroke="rgba(16,16,16,0.72)"
                    strokeWidth={2.8}
                  />
                  {/* Outer dashed ring */}
                  <circle
                    cx={pRing.x}
                    cy={pRing.y}
                    r={7.6}
                    fill="none"
                    stroke="rgba(229,229,229,0.58)"
                    strokeWidth={1}
                    strokeDasharray="2.2 1.8"
                  />
                  {/* Crisp inner hollow ring */}
                  <circle
                    cx={pRing.x}
                    cy={pRing.y}
                    r={5.1}
                    fill="none"
                    stroke="#e5e5e5"
                    strokeWidth={1.55}
                  />
                </g>
              );
            })}

          {/* Missing reference hues (dashed hollow dots just inside the hue ring) */}
          {!isAnalyzing &&
            activeMissingRefHues.map((m) => {
              const angle = activeWheelMode === "rgb" ? m.stdHue : m.rybHue;
              const pDot = polarToCartesian(angle, RING_INNER_R - 9);
              const pRim = polarToCartesian(angle, RING_INNER_R - 1);
              return (
                <g
                  key={`missing-ref-${m.index}`}
                  opacity={hasFocus ? 0.3 : 0.92}
                  style={{ transition: opacityTransition }}
                >
                  <title>{`Missing in photo: ${m.hueName} (in reference)`}</title>
                  <circle cx={pDot.x} cy={pDot.y} r={9} fill="transparent" />
                  <line
                    x1={pRim.x}
                    y1={pRim.y}
                    x2={pDot.x}
                    y2={pDot.y}
                    stroke="rgba(229,229,229,0.3)"
                    strokeWidth={1}
                    strokeDasharray="1.5 2"
                  />
                  <circle
                    cx={pDot.x}
                    cy={pDot.y}
                    r={4.8}
                    fill="rgba(20,20,20,0.78)"
                    stroke="#e5e5e5"
                    strokeWidth={1.3}
                    strokeDasharray="2.1 1.6"
                  />
                </g>
              );
            })}

          {/* Center hub */}
          <circle
            cx={CENTER}
            cy={CENTER}
            r={3}
            fill="#2b2b2b"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth={1}
            className="pointer-events-none"
          />

          {/* Curved arc connectors & dashed suggested-target shapes */}
          {!isAnalyzing &&
            swatches.map((sw) => {
              const isAchromatic = sw.oklch[1] < ACHROMATIC_CHROMA_THRESHOLD;
              if (effectivePureHue && isAchromatic) return null;
              const srcAngle = activeWheelMode === "rgb" ? sw.stdHue : sw.rybHue;
              const chromaNorm = Math.min(1, Math.max(0, (sw.oklch[1] - 0.02) / 0.24));
              const radial = effectivePureHue
                ? PURE_HUE_R
                : MIN_DOT_R + chromaNorm * (MAX_DOT_R - MIN_DOT_R);
              const targetAngle = animated.targets[sw.id] ?? srcAngle;
              const delta = shortestAngularDelta(srcAngle, targetAngle);
              const isFocused = focusedSwatchId === sw.id;
              const dimmed = hasFocus && !isFocused;
              const isActiveShift = !sw.muted && !sw.pinned && Math.abs(delta) >= 0.8;

              if (!isActiveShift) return null;

              const targetPos = polarToCartesian(targetAngle, radial);
              const arrowDir = delta >= 0 ? 1 : -1;
              // Leave a crisp gap so the arrowhead lands cleanly on the outer edge of the dashed target ring
              const targetR = isFocused ? 7.8 : 6.8;
              const endAngleOffsetDeg =
                (targetR / Math.max(radial, 1)) * (180 / Math.PI);
              const arrowEndAngle =
                Math.abs(delta) > endAngleOffsetDeg + 2
                  ? targetAngle - arrowDir * endAngleOffsetDeg
                  : targetAngle;
              const arcPath = describeArc(srcAngle, arrowEndAngle, radial);
              const arrowTip = polarToCartesian(arrowEndAngle, radial);
              const tipBase = polarToCartesian(arrowEndAngle - arrowDir * 5, radial);
              const tangentAngle = Math.atan2(
                arrowTip.y - tipBase.y,
                arrowTip.x - tipBase.x
              );
              const wingLen = isFocused ? 5.6 : 4.8;
              const wing1x = arrowTip.x - wingLen * Math.cos(tangentAngle - 0.52);
              const wing1y = arrowTip.y - wingLen * Math.sin(tangentAngle - 0.52);
              const wing2x = arrowTip.x - wingLen * Math.cos(tangentAngle + 0.52);
              const wing2y = arrowTip.y - wingLen * Math.sin(tangentAngle + 0.52);
              const targetSat = effectivePureHue ? 0.88 : 0.72;
              const targetFill =
                activeWheelMode === "rgb"
                  ? rgbToHex(hslToRgb(targetAngle, targetSat, 0.56))
                  : rybHueToHex(targetAngle, targetSat, 0.56);

              return (
                <g
                  key={`arc-${sw.id}`}
                  opacity={dimmed ? 0.16 : 0.96}
                  style={{ transition: opacityTransition }}
                  className="pointer-events-none"
                >
                  {/* Dashed suggested target shape */}
                  <circle
                    cx={targetPos.x}
                    cy={targetPos.y}
                    r={targetR}
                    fill={targetFill}
                    fillOpacity={isFocused ? 0.88 : 0.68}
                    stroke="#f5f5f5"
                    strokeWidth={isFocused ? 1.5 : 1.25}
                    strokeDasharray="2.4 2"
                  />
                  {arcPath && (
                    <path
                      d={arcPath}
                      fill="none"
                      stroke="rgba(245,245,245,0.88)"
                      strokeWidth={isFocused ? 1.9 : 1.4}
                      strokeLinecap="round"
                    />
                  )}
                  {/* Filled arrowhead */}
                  <polygon
                    points={`${arrowTip.x.toFixed(2)},${arrowTip.y.toFixed(2)} ${wing1x.toFixed(2)},${wing1y.toFixed(2)} ${wing2x.toFixed(2)},${wing2y.toFixed(2)}`}
                    fill="#f5f5f5"
                  />
                </g>
              );
            })}

          {/* Tone-tint diamond markers (shadow / midtone / highlight casts) */}
          {!isAnalyzing &&
            effectiveShowTones &&
            toneSamples?.map((ts) => {
              const toneAngle = ts.isNeutral
                ? NEUTRAL_TONE_ANGLES[ts.id]
                : activeWheelMode === "rgb"
                  ? ts.stdHue
                  : ts.rybHue;
              const chromaNorm = Math.min(
                1,
                Math.max(0, (ts.oklch[1] - 0.02) / 0.24)
              );
              const radial = ts.isNeutral
                ? TONE_NEUTRAL_R
                : effectivePureHue
                  ? TONE_PURE_HUE_R
                  : MIN_DOT_R + chromaNorm * (MAX_DOT_R - MIN_DOT_R);
              const pos = polarToCartesian(toneAngle, radial);
              const d = 4.6;
              const points = `${pos.x.toFixed(2)},${(pos.y - d).toFixed(2)} ${(pos.x + d).toFixed(2)},${pos.y.toFixed(2)} ${pos.x.toFixed(2)},${(pos.y + d).toFixed(2)} ${(pos.x - d).toFixed(2)},${pos.y.toFixed(2)}`;
              const fillHex = ts.isNeutral
                ? effectivePureHue
                  ? rgbToHex(neutralGrayRgb(ts.oklch[0]))
                  : rgbToHex(ts.rgb)
                : effectivePureHue
                  ? rgbToHex(pureHueRgb(toneAngle, activeWheelMode))
                  : rgbToHex(ts.rgb);

              return (
                <g
                  key={`tone-${ts.id}`}
                  opacity={hasFocus ? 0.26 : 0.94}
                  style={{ transition: opacityTransition }}
                >
                  <title>{`${ts.label} · ${ts.castDetail}`}</title>
                  <circle cx={pos.x} cy={pos.y} r={8.5} fill="transparent" />
                  <polygon
                    points={points}
                    fill={fillHex}
                    stroke="#e5e5e5"
                    strokeWidth={1.15}
                    strokeLinejoin="round"
                    strokeDasharray={ts.isNeutral ? "1.6 1.2" : undefined}
                  />
                </g>
              );
            })}

          {/* Reference target hollow diamond markers */}
          {!isAnalyzing &&
            showReferenceMarkers &&
            referenceSwatches?.map((refSw) => {
              const isAchromatic = refSw.oklch[1] < ACHROMATIC_CHROMA_THRESHOLD;
              const refAngle =
                activeWheelMode === "rgb" ? refSw.stdHue : refSw.rybHue;
              const chromaNorm = Math.min(
                1,
                Math.max(0, (refSw.oklch[1] - 0.02) / 0.24)
              );
              // Keep achromatic reference swatches at their real position instead of
              // spreading them artificially across unrelated hue spokes in Pure Hue mode.
              const radial =
                effectivePureHue && !isAchromatic
                  ? PURE_HUE_R
                  : MIN_DOT_R + chromaNorm * (MAX_DOT_R - MIN_DOT_R);
              const pos = polarToCartesian(refAngle, radial);
              const d = 6.2;
              const points = `${pos.x.toFixed(2)},${(pos.y - d).toFixed(2)} ${(pos.x + d).toFixed(2)},${pos.y.toFixed(2)} ${pos.x.toFixed(2)},${(pos.y + d).toFixed(2)} ${(pos.x - d).toFixed(2)},${pos.y.toFixed(2)}`;
              const realHex = rgbToHex(refSw.rgb);
              const fillHex = effectivePureHue
                ? isAchromatic
                  ? rgbToHex(neutralGrayRgb(refSw.oklch[0]))
                  : rgbToHex(pureHueRgb(refAngle, activeWheelMode))
                : realHex;
              const refName =
                refSw.label ??
                getHueName(
                  refSw.stdHue,
                  isAchromatic || refSw.oklch[1] < 0.025 ? 0.04 : undefined
                );
              const refTooltip = referenceLabel
                ? `Ref (${referenceLabel}): ${refName} · ${realHex}`
                : `Ref: ${refName} · ${realHex}`;

              return (
                <g
                  key={`ref-${refSw.id}`}
                  opacity={hasFocus ? 0.28 : 0.94}
                  style={{ transition: opacityTransition }}
                >
                  <title>{refTooltip}</title>
                  <circle cx={pos.x} cy={pos.y} r={9.5} fill="transparent" />
                  <polygon
                    points={points}
                    fill={fillHex}
                    fillOpacity={0.28}
                    stroke="#f5f5f5"
                    strokeWidth={1.3}
                    strokeLinejoin="round"
                  />
                </g>
              );
            })}

          {/* Numbered source swatch dots */}
          {!isAnalyzing &&
            swatches.map((sw, index) => {
              const isAchromatic = sw.oklch[1] < ACHROMATIC_CHROMA_THRESHOLD;
              const srcAngle =
                activeWheelMode === "rgb" ? sw.stdHue : sw.rybHue;
              const chromaNorm = Math.min(
                1,
                Math.max(0, (sw.oklch[1] - 0.02) / 0.24)
              );
              // Keep achromatic/near-neutral swatches at their actual position when Pure Hue
              // is enabled so they never jump onto unrelated hue spokes (e.g. Orange/Blue).
              const radial =
                effectivePureHue && !isAchromatic
                  ? PURE_HUE_R
                  : MIN_DOT_R + chromaNorm * (MAX_DOT_R - MIN_DOT_R);
              const pos = polarToCartesian(srcAngle, radial);
              const relWeight = Math.min(1, sw.weight / maxWeight);
              const dotR = 7.2 + relWeight * 2.2;
              const isFocused = focusedSwatchId === sw.id;
              const dimmed = hasFocus && !isFocused;
              const effDelta = (shiftMap.get(sw.id) ?? 0) * strength;
              const realHex = rgbToHex(sw.rgb);
              const dotRgb = effectivePureHue
                ? isAchromatic
                  ? neutralGrayRgb(sw.oklch[0])
                  : pureHueRgb(srcAngle, activeWheelMode)
                : sw.rgb;
              const fillHex = effectivePureHue ? rgbToHex(dotRgb) : realHex;
              const labelName = sw.label
                ? sw.label
                : getHueName(
                    sw.stdHue,
                    isAchromatic || sw.oklch[1] < 0.025 ? 0.04 : undefined
                  );
              const tooltip = `#${index + 1} ${labelName} · ${realHex}`;

              return (
                <g
                  key={sw.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Swatch ${index + 1}: ${labelName} ${realHex}${sw.muted ? " (muted)" : ""}${sw.pinned ? " (pinned)" : ""}`}
                  aria-pressed={isFocused}
                  onClick={() => onFocusSwatch(isFocused ? null : sw.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onFocusSwatch(isFocused ? null : sw.id);
                    }
                  }}
                  onMouseEnter={() => onFocusSwatch(sw.id)}
                  onMouseLeave={() => onFocusSwatch(null)}
                  className="cursor-pointer focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/80"
                  opacity={sw.muted ? 0.28 : dimmed ? 0.32 : 1}
                  style={{ transition: opacityTransition }}
                >
                  <title>{tooltip}</title>

                  {/* Invisible hit expansion ring (min 32px diameter equivalent) */}
                  <circle cx={pos.x} cy={pos.y} r={16} fill="transparent" />

                  {/* Pinned lock halo */}
                  {sw.pinned && (
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={dotR + 3.2}
                      fill="none"
                      stroke="#e5e5e5"
                      strokeWidth={1.2}
                      strokeDasharray="2 2"
                    />
                  )}

                  {/* Focus ring */}
                  {isFocused && (
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={dotR + 3.4}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth={1.4}
                    />
                  )}

                  {/* Primary numbered swatch dot */}
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={dotR}
                    fill={fillHex}
                    stroke={
                      Math.abs(effDelta) >= 0.8 && !sw.muted && !sw.pinned
                        ? "rgba(255,255,255,0.82)"
                        : "rgba(255,255,255,0.45)"
                    }
                    strokeWidth={1.4}
                    strokeDasharray={
                      sw.muted || (effectivePureHue && isAchromatic)
                        ? "2 2"
                        : undefined
                    }
                  />

                  {/* Matching index number */}
                  <text
                    x={pos.x}
                    y={pos.y + 0.3}
                    fill={contrastInk(dotRgb)}
                    fontSize="8"
                    fontWeight={600}
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="pointer-events-none tabular-nums-data"
                  >
                    {index + 1}
                  </text>
                </g>
              );
            })}

          {/* Analyzing shimmer ring overlay */}
          {isAnalyzing && (
            <circle
              cx={CENTER}
              cy={CENTER}
              r={46}
              fill="none"
              stroke="rgba(229,229,229,0.16)"
              strokeWidth={1}
              strokeDasharray="6 6"
            />
          )}
        </svg>
      </div>

      {!isAnalyzing &&
        (swatches.length > 0 ||
          missingAnchors.length > 0 ||
          activeMissingRefHues.length > 0 ||
          isTargetRingMode ||
          showReferenceMarkers) && (
        <div className="mt-1.5 flex max-w-[264px] flex-col items-center gap-1 text-center text-[10px] leading-snug text-[#737373]">
          {isTargetRingMode ? (
            <p className="flex flex-wrap items-center justify-center gap-1 text-[#9a9a9a]">
              <svg
                width="10"
                height="10"
                viewBox="0 0 12 12"
                className="shrink-0"
                aria-hidden="true"
              >
                <circle
                  cx="6"
                  cy="6"
                  r="4.8"
                  fill="none"
                  stroke="rgba(229,229,229,0.58)"
                  strokeWidth="1"
                  strokeDasharray="2 1.6"
                />
                <circle
                  cx="6"
                  cy="6"
                  r="2.8"
                  fill="none"
                  stroke="#e5e5e5"
                  strokeWidth="1.2"
                />
              </svg>
              <span>
                {hasLockedPalette && lockedPaletteLabel
                  ? `Hollow rings show ${lockedPaletteLabel} targets.`
                  : "Hollow rings show Reference targets."}
              </span>
            </p>
          ) : (
            swatches.length > 0 && (
              <p>
                Dashed rings show target hues.
                {canRotate ? " Drag the ring to rotate." : " Arrows show hue shifts."}
              </p>
            )
          )}
          {showReferenceMarkers && !isTargetRingMode && (
            <p
              className="flex flex-wrap items-center justify-center gap-1 text-[#9a9a9a]"
              title={referenceLabel}
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 10 10"
                className="shrink-0"
                aria-hidden="true"
              >
                <polygon
                  points="5,1 9,5 5,9 1,5"
                  fill="rgba(245,245,245,0.16)"
                  stroke="#e5e5e5"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
              </svg>
              <span>Hollow diamonds show Reference targets</span>
            </p>
          )}
          {activeMissingRefHues.length > 0 && (
            <p className="flex flex-wrap items-center justify-center gap-1 text-[#9a9a9a]">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-dashed border-[#e5e5e5]/85"
                aria-hidden="true"
              />
              <span>
                Missing in photo:{" "}
                {activeMissingRefHues.map((m) => m.hueName).join(", ")}
              </span>
            </p>
          )}
          {missingAnchors.length > 0 && (
            <p className="flex flex-wrap items-center justify-center gap-1 text-[#9a9a9a]">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-dashed border-[#e5e5e5]/85"
                aria-hidden="true"
              />
              <span>
                Missing anchor{missingAnchors.length > 1 ? "s" : ""}:{" "}
                {missingAnchors.map((m) => m.hueName).join(", ")}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
