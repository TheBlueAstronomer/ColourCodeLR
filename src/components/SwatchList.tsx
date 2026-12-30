import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  GitMerge,
  Pencil,
  Pipette,
  Plus,
  RotateCcw,
  User,
  X,
} from "lucide-react";
import {
  describeHueDetail,
  getHueName,
  hslToRgb,
  normalizeHue,
  rgbToHex,
  rgbToHsl,
} from "../engine/colorSpace";
import { fromRybHue, rybHueToHex } from "../engine/rybWheel";
import type {
  BleedRiskPair,
  ExtractedSwatch,
  HarmonySuggestion,
  HueCollision,
  LrMergePair,
  PlannerMode,
  SwatchAdjustment,
  ToneSample,
} from "../types/contract";
import { MorphIcon } from "./MorphIcon";
import { RollingNumber } from "./RollingNumber";

export type { SwatchAdjustment } from "../types/contract";

export interface SwatchListProps {
  swatches: ExtractedSwatch[];
  harmony: HarmonySuggestion | null;
  strength: number;
  swatchCountK: number;
  onChangeSwatchCountK: (k: number) => void;
  tooLittleColor: boolean;
  isAnalyzing: boolean;
  showLabourLabel: boolean;
  isDraggingStrength: boolean;
  focusedSwatchId: string | null;
  onFocusSwatch: (id: string | null) => void;
  onTogglePin: (id: string) => void;
  onToggleMute: (id: string) => void;
  onToggleSkinTone?: (id: string) => void;
  onRemoveSwatch: (id: string) => void;
  onEditSwatch: (id: string, rgb: [number, number, number]) => void;
  onResetSwatches: () => void;
  canResetSwatches: boolean;
  onAddManualSwatch: (rgb: [number, number, number]) => void;
  isPickingColor: boolean;
  onTogglePickingColor: () => void;
  onStartPickForSwatch: (id: string) => void;
  onCancelPick?: () => void;
  pickingTargetId: string | null;
  canPickFromImage: boolean;
  maxCustomReached?: boolean;
  onRenameSwatch?: (id: string, label: string) => void;
  plannerMode?: PlannerMode;
  collisions?: HueCollision[];
  lrMergePairs?: LrMergePair[];
  onMergeLrDuplicates?: () => void;
  bleedRiskPairs?: BleedRiskPair[];
  anchorOverrides?: Record<string, number>;
  onOverrideSwatchAnchor?: (swatchId: string, anchorIndex: number | null) => void;
  swatchAdjustments?: Record<string, SwatchAdjustment>;
  onSwatchAdjustmentChange?: (swatchId: string, adj: SwatchAdjustment) => void;
  toneSamples?: ToneSample[];
}

const MICRO_SLIDER_CLASS =
  "relative z-10 h-3.5 w-full cursor-pointer appearance-none bg-transparent disabled:cursor-not-allowed [&::-webkit-slider-runnable-track]:h-[3px] [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-white/[0.12] [&::-webkit-slider-thumb]:-mt-[4px] [&::-webkit-slider-thumb]:h-[11px] [&::-webkit-slider-thumb]:w-[11px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black/45 [&::-webkit-slider-thumb]:bg-[#e5e5e5] [&::-webkit-slider-thumb]:shadow-[0_1px_2px_rgba(0,0,0,0.45)] [&::-webkit-slider-thumb]:transition-transform [&::-webkit-slider-thumb]:hover:scale-110 disabled:[&::-webkit-slider-thumb]:hover:scale-100";

const K_OPTIONS = [3, 4, 5, 6] as const;

const TONE_LABELS: Record<ToneSample["id"], string> = {
  shadow: "Shadows",
  midtone: "Midtones",
  highlight: "Highlights",
};

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function parseHexToRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return null;
}

function rgbEqual(
  a: [number, number, number],
  b: [number, number, number]
): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function shiftHexColor(
  rgb: [number, number, number],
  deltaDeg: number,
  deltaSat = 0,
  deltaLum = 0
): string {
  if (
    Math.abs(deltaDeg) < 0.05 &&
    Math.abs(deltaSat) < 0.005 &&
    Math.abs(deltaLum) < 0.005
  ) {
    return rgbToHex(rgb);
  }
  const [h0, s0, l0] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const h = normalizeHue(h0 + deltaDeg);
  const s = clamp01(
    deltaSat >= 0 ? s0 + (1 - s0) * deltaSat * 0.65 : s0 * (1 + deltaSat)
  );
  const l = clamp01(
    deltaLum >= 0 ? l0 + (1 - l0) * deltaLum * 0.45 : l0 * (1 + deltaLum * 0.65)
  );
  return rgbToHex(hslToRgb(h, s, l));
}

function lowerFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function upperFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function describeHueMove(
  absDelta: number,
  targetHueName: string,
  pinned: boolean,
  muted: boolean,
  label?: string
): {
  text: string;
  tone: "aligned" | "subtle" | "moderate" | "strong" | "inactive";
} {
  let phrase: string;
  let tone: "aligned" | "subtle" | "moderate" | "strong" | "inactive";

  if (muted) {
    phrase = "Ignored";
    tone = "inactive";
  } else if (pinned) {
    phrase = "Locked (anchor)";
    tone = "inactive";
  } else if (absDelta < 0.8) {
    phrase = "Aligned";
    tone = "aligned";
  } else if (absDelta < 7) {
    phrase = `Small shift toward ${targetHueName}`;
    tone = "subtle";
  } else if (absDelta < 16) {
    phrase = `Shift toward ${targetHueName}`;
    tone = "moderate";
  } else {
    phrase = `Large shift toward ${targetHueName}`;
    tone = "strong";
  }

  const trimmedLabel = label?.trim();
  if (trimmedLabel) {
    return {
      text: `${trimmedLabel}: ${lowerFirst(phrase)}`,
      tone,
    };
  }
  return { text: phrase, tone };
}

function formatToneCast(sample: ToneSample): string {
  if (sample.pixelCount <= 0) return "None";
  if (sample.isNeutral) return "Neutral";
  const stripped = sample.castDetail
    .replace(
      /^(near-white|highlight|highlights|midtone|midtones|shadow|shadows|dark|neutral)\s*·\s*/i,
      ""
    )
    .trim();
  if (!stripped) return upperFirst(`${sample.hueName} cast`);
  return upperFirst(stripped);
}

function formatMissingAnchorCallout(
  missing: NonNullable<HarmonySuggestion["missingAnchors"]>
): string {
  const names = missing.map((m) => upperFirst(m.hueName));
  if (names.length === 1) {
    const h = normalizeHue(missing[0].anchorStdHue);
    const zone = h >= 145 && h <= 295 ? "shadow" : "highlight";
    return `${names[0]} anchor missing. Add it with Lightroom ${zone} grading or a local mask.`;
  }
  const joined =
    names.length === 2
      ? `${names[0]} and ${names[1]}`
      : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  return `${joined} anchors missing. Add them with Lightroom grading or a local mask.`;
}

function formatSignedPct(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

function formatSignedDeg(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}°`;
}

export function SwatchList({
  swatches,
  harmony,
  strength,
  swatchCountK,
  onChangeSwatchCountK,
  tooLittleColor,
  isAnalyzing,
  showLabourLabel,
  isDraggingStrength,
  focusedSwatchId,
  onFocusSwatch,
  onTogglePin,
  onToggleMute,
  onToggleSkinTone,
  onRemoveSwatch,
  onEditSwatch,
  onResetSwatches,
  canResetSwatches,
  onAddManualSwatch,
  isPickingColor,
  onTogglePickingColor,
  onStartPickForSwatch,
  onCancelPick,
  pickingTargetId,
  canPickFromImage,
  maxCustomReached = false,
  onRenameSwatch,
  plannerMode = "harmony",
  collisions,
  lrMergePairs,
  onMergeLrDuplicates,
  bleedRiskPairs,
  anchorOverrides,
  onOverrideSwatchAnchor,
  swatchAdjustments,
  onSwatchAdjustmentChange,
  toneSamples,
}: SwatchListProps) {
  const [showAddPopover, setShowAddPopover] = useState(false);
  const [manualHex, setManualHex] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editHex, setEditHex] = useState("");
  const [editLabel, setEditLabel] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const addPopoverWrapRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const prevPickingTargetIdRef = useRef<string | null>(pickingTargetId);
  const copiedTimerRef = useRef<number | null>(null);

  const isReferenceMode = plannerMode === "reference";

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isPickingColor) {
      setShowAddPopover(false);
    }
  }, [isPickingColor]);

  useEffect(() => {
    if (!showAddPopover) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        addPopoverWrapRef.current &&
        !addPopoverWrapRef.current.contains(e.target as Node)
      ) {
        setShowAddPopover(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [showAddPopover]);

  useEffect(() => {
    const prevTarget = prevPickingTargetIdRef.current;
    prevPickingTargetIdRef.current = pickingTargetId;
    if (!editingId) return;
    const sw = swatches.find((s) => s.id === editingId);
    if (!sw) {
      setEditingId(null);
      return;
    }
    if (prevTarget === editingId && pickingTargetId === null) {
      setEditHex(rgbToHex(sw.rgb));
    }
  }, [editingId, pickingTargetId, swatches]);

  useEffect(() => {
    if (renamingId && !swatches.some((s) => s.id === renamingId)) {
      setRenamingId(null);
    }
  }, [renamingId, swatches]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const handleStartEdit = (sw: ExtractedSwatch) => {
    setShowAddPopover(false);
    setRenamingId(null);
    setEditingId((cur) => {
      if (cur === sw.id) return null;
      setEditHex(rgbToHex(sw.rgb));
      setEditLabel(sw.label ?? "");
      return sw.id;
    });
  };

  const handleCommitEdit = (sw: ExtractedSwatch) => {
    const rgb = parseHexToRgb(editHex);
    if (!rgb) return;
    if (!rgbEqual(rgb, sw.rgb)) {
      onEditSwatch(sw.id, rgb);
    }
    if (onRenameSwatch) {
      const nextLabel = editLabel.trim();
      if (nextLabel !== (sw.label ?? "")) {
        onRenameSwatch(sw.id, nextLabel);
      }
    }
    setEditingId(null);
  };

  const handleStartInlineRename = (sw: ExtractedSwatch) => {
    if (!onRenameSwatch) return;
    setRenamingId(sw.id);
    setRenameDraft(sw.label ?? "");
  };

  const handleCommitInlineRename = (sw: ExtractedSwatch) => {
    if (onRenameSwatch) {
      const nextLabel = renameDraft.trim();
      if (nextLabel !== (sw.label ?? "")) {
        onRenameSwatch(sw.id, nextLabel);
      }
    }
    setRenamingId(null);
  };

  const handleCopySuggested = (id: string, hex: string) => {
    if (!navigator.clipboard?.writeText) return;
    navigator.clipboard
      .writeText(hex)
      .then(() => {
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        setCopiedId(id);
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedId((cur) => (cur === id ? null : cur));
        }, 1200);
      })
      .catch(() => {
        // Clipboard unavailable or permission denied — ignore silently
      });
  };

  const handleManualAdd = () => {
    const rgb = parseHexToRgb(manualHex);
    if (!rgb) return;
    onAddManualSwatch(rgb);
    setManualHex("");
    setShowAddPopover(false);
  };

  const showRows = !isAnalyzing && swatches.length > 0;
  const parsedManualRgb = parseHexToRgb(manualHex);
  const missingAnchors = harmony?.missingAnchors ?? [];
  const activeLrMergePairs = lrMergePairs ?? [];
  const activeBleedRiskPairs = bleedRiskPairs ?? [];
  const showToneSamples = !isAnalyzing && !!toneSamples && toneSamples.length > 0;
  const showMissingAnchors =
    !isReferenceMode && showRows && missingAnchors.length > 0;
  const showLrMergeBanner =
    showRows && activeLrMergePairs.length > 0 && !!onMergeLrDuplicates;

  return (
    <section aria-label="Extracted Swatches" className="relative flex flex-col gap-2">
      {/* Header row + Add/Pick controls + k selector */}
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#a3a3a3]">
            Swatches
          </h2>
          {showLabourLabel && isAnalyzing && (
            <span className="truncate text-[10px] text-[#737373] transition-opacity duration-150">
              Analyzing...
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {canResetSwatches && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setRenamingId(null);
                onResetSwatches();
              }}
              title="Restore auto-extracted swatches"
              aria-label="Reset swatches"
              className="hit-expand inline-flex h-[22px] items-center gap-1 rounded-[6px] border border-white/[0.08] bg-[#242424] px-1.5 text-[10px] font-medium text-[#9a9a9a] transition-all duration-150 hover:bg-[#2d2d2d] hover:text-[#e5e5e5] active:scale-95"
            >
              <RotateCcw className="h-2.5 w-2.5" strokeWidth={2} />
            </button>
          )}

          {/* Eyedropper pick button */}
          <button
            type="button"
            disabled={!canPickFromImage || maxCustomReached}
            onClick={onTogglePickingColor}
            aria-pressed={isPickingColor}
            title={
              maxCustomReached
                ? "Maximum 12 swatches reached"
                : isPickingColor
                  ? "Exit pick mode (Esc)"
                  : "Pick a custom swatch from the photo"
            }
            className={`hit-expand inline-flex h-[22px] items-center gap-1 rounded-[6px] border px-1.5 text-[10px] font-medium transition-all duration-150 active:scale-95 ${
              !canPickFromImage || maxCustomReached
                ? "cursor-not-allowed border-white/[0.04] text-[#525252]"
                : isPickingColor
                  ? "border-white/[0.3] bg-[#e5e5e5] text-[#141414]"
                  : "border-white/[0.08] bg-[#242424] text-[#b5b5b5] hover:bg-[#2d2d2d] hover:text-[#e5e5e5]"
            }`}
          >
            <Pipette className="h-3 w-3" strokeWidth={1.8} />
            Pick
          </button>

          {/* Manual hex / color add button */}
          <div ref={addPopoverWrapRef} className="relative">
            <button
              type="button"
              disabled={maxCustomReached}
              onClick={() => {
                setEditingId(null);
                setRenamingId(null);
                setManualHex("");
                setShowAddPopover((v) => !v);
              }}
              aria-expanded={showAddPopover}
              aria-label="Add custom swatch by hex"
              title={
                maxCustomReached
                  ? "Maximum 12 swatches reached"
                  : "Add a custom swatch manually"
              }
              className={`hit-expand flex h-[22px] w-[22px] items-center justify-center rounded-[6px] border transition-all duration-150 active:scale-95 ${
                maxCustomReached
                  ? "cursor-not-allowed border-white/[0.04] text-[#525252]"
                  : showAddPopover
                    ? "border-white/[0.24] bg-[#363636] text-[#f5f5f5]"
                    : "border-white/[0.08] bg-[#242424] text-[#b5b5b5] hover:bg-[#2d2d2d] hover:text-[#e5e5e5]"
              }`}
            >
              <Plus className="h-3 w-3" strokeWidth={2} />
            </button>

            <AnimatePresence>
              {showAddPopover && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.94, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: -3 }}
                  transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                  style={{ transformOrigin: "top right" }}
                  className="absolute right-0 top-full z-30 mt-2 w-[212px] rounded-[10px] border border-white/[0.14] bg-[#242424] p-2.5 shadow-[0_12px_30px_rgba(0,0,0,0.55)]"
                >
                  <p className="mb-2 text-[10px] font-medium uppercase tracking-[0.07em] text-[#a3a3a3]">
                    Add Custom Swatch
                  </p>
                  <div className="flex items-center gap-2">
                    <label
                      className="relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-[6px] border border-white/[0.16]"
                      style={{
                        backgroundColor: parsedManualRgb
                          ? rgbToHex(parsedManualRgb)
                          : "#404040",
                      }}
                    >
                      <input
                        type="color"
                        value={
                          parsedManualRgb ? rgbToHex(parsedManualRgb) : "#808080"
                        }
                        onChange={(e) => setManualHex(e.target.value)}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        aria-label="Choose custom swatch color"
                      />
                    </label>
                    <input
                      type="text"
                      value={manualHex}
                      onChange={(e) => setManualHex(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleManualAdd();
                        if (e.key === "Escape") setShowAddPopover(false);
                      }}
                      placeholder="#RRGGBB"
                      className="h-7 min-w-0 flex-1 rounded-[6px] border border-white/[0.12] bg-[#1a1a1a] px-2 font-mono text-[11px] uppercase text-[#e5e5e5] slashed-zero-data focus:border-white/[0.3] focus:outline-none"
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowAddPopover(false)}
                      className="h-6 rounded-[5px] px-2 text-[10px] text-[#a3a3a3] hover:text-[#e5e5e5]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!parsedManualRgb}
                      onClick={handleManualAdd}
                      className="btn-primary-neutral h-6 rounded-[5px] px-2.5 text-[10px] font-semibold"
                    >
                      Add
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* k swatch count selector */}
          <div
            className="inline-flex items-center rounded-[7px] border border-white/[0.06] bg-[#181818] p-0.5"
            role="group"
            aria-label="Auto-extracted swatch count"
          >
            {K_OPTIONS.map((k) => {
              const active = swatchCountK === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => onChangeSwatchCountK(k)}
                  aria-pressed={active}
                  className={`hit-expand relative h-[18px] min-w-[20px] rounded-[5px] text-[10px] font-medium tabular-nums-data transition-colors duration-150 active:scale-95 ${
                    active
                      ? "bg-[#333333] text-[#e5e5e5] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "text-[#737373] hover:text-[#a3a3a3]"
                  }`}
                >
                  {k}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Pre-Flight LR Parity Guard: duplicate merge banner */}
      {showLrMergeBanner && onMergeLrDuplicates && (
        <div className="flex items-center justify-between gap-2 rounded-[8px] border border-white/[0.12] bg-[#202020] px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-[#c4c4c4]">
            <GitMerge
              className="h-3 w-3 shrink-0 text-[#a3a3a3]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="truncate tabular-nums-data">
              {activeLrMergePairs.length} duplicate
              {activeLrMergePairs.length === 1 ? "" : "s"} in Lightroom
            </span>
          </div>
          <button
            type="button"
            onClick={onMergeLrDuplicates}
            title="Mute lower-weight swatches that Lightroom Classic merges, so preview matches Apply"
            className="shrink-0 rounded-[5px] border border-white/[0.18] bg-[#2c2c2c] px-2 py-[2px] text-[9.5px] font-medium text-[#e5e5e5] transition-colors duration-150 hover:border-white/[0.28] hover:bg-[#363636] active:scale-95"
          >
            Merge duplicates
          </button>
        </div>
      )}

      {/* Skeleton loading state */}
      {isAnalyzing && (
        <div className="flex flex-col gap-1.5" aria-busy="true">
          {Array.from({ length: swatchCountK }).map((_, idx) => (
            <div
              key={`sk-${idx}`}
              className="flex items-center gap-2.5 rounded-[10px] border border-white/[0.06] bg-[#222222] px-2.5 py-2"
            >
              <div className="h-7 w-9 shrink-0 rounded-[5px] skeleton-pulse" />
              <div className="flex flex-1 flex-col gap-1.5">
                <div className="h-2.5 w-20 rounded skeleton-pulse" />
                <div className="h-2 w-24 rounded skeleton-pulse" />
              </div>
              <div className="h-4 w-9 rounded skeleton-pulse" />
            </div>
          ))}
        </div>
      )}

      {/* Monochrome / low-color edge state */}
      {!isAnalyzing && tooLittleColor && swatches.length === 0 && (
        <div className="rounded-[10px] border border-white/[0.08] bg-[#242424] px-3 py-3 text-center">
          <p className="text-[12px] font-medium text-[#e5e5e5] [text-wrap:balance]">
            Not enough color to build a harmony
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-[#737373]">
            Use <span className="text-[#d4d4d4]">Pick</span> or{" "}
            <span className="text-[#d4d4d4]">+</span> to add swatches.
          </p>
        </div>
      )}

      {/* Empty prompt (no image loaded yet) */}
      {!isAnalyzing && !tooLittleColor && swatches.length === 0 && (
        <div className="rounded-[10px] border border-dashed border-white/[0.08] bg-[#1b1b1b] px-3 py-4 text-center">
          <p className="text-[11px] text-[#737373]">
            Extracted swatches appear here.
          </p>
        </div>
      )}

      {/* Active swatch rows */}
      {showRows && (
        <ul className="flex flex-col gap-1.5">
          <AnimatePresence mode="popLayout" initial={false}>
            {swatches.map((sw, index) => {
              const shift = harmony?.shifts.find((s) => s.swatchId === sw.id);
              const rawDelta = shift?.deltaHueDeg ?? 0;
              const effectiveDelta =
                sw.muted || sw.pinned ? 0 : rawDelta * strength;
              const absEffDelta = Math.abs(effectiveDelta);
              const adj = swatchAdjustments?.[sw.id] ?? {
                deltaSat: 0,
                deltaLum: 0,
              };
              const satPct = Math.round(adj.deltaSat * 100);
              const lumPct = Math.round(adj.deltaLum * 100);
              const hasAnyTrim = satPct !== 0 || lumPct !== 0;

              const beforeHex = rgbToHex(sw.rgb);
              const effDeltaSat =
                sw.muted || sw.pinned ? 0 : adj.deltaSat * strength;
              const effDeltaLum =
                sw.muted || sw.pinned ? 0 : adj.deltaLum * strength;
              const afterHex = shiftHexColor(
                sw.rgb,
                effectiveDelta,
                effDeltaSat,
                effDeltaLum
              );

              const [, hslSat, hslLum] = rgbToHsl(
                sw.rgb[0],
                sw.rgb[1],
                sw.rgb[2]
              );
              const sourceHueName = getHueName(sw.stdHue, hslSat);
              const hueDetail = describeHueDetail(sw.stdHue, hslSat, hslLum);
              const showDetailedCast =
                sw.isNeutralTint ||
                hslSat < 0.18 ||
                hslLum < 0.22 ||
                hslLum > 0.82;
              const metaCue = showDetailedCast ? hueDetail : sourceHueName;

              const targetHueName = getHueName(
                normalizeHue(sw.stdHue + effectiveDelta)
              );
              const trimmedLabel = sw.label?.trim();
              const move = describeHueMove(
                absEffDelta,
                targetHueName,
                sw.pinned,
                sw.muted,
                trimmedLabel
              );

              const isFocused = focusedSwatchId === sw.id;
              const hasFocus = focusedSwatchId !== null;
              const areaPct = Math.round(sw.areaFraction * 100);
              const hasEffAdj =
                !sw.muted &&
                !sw.pinned &&
                (Math.abs(effDeltaSat) >= 0.005 ||
                  Math.abs(effDeltaLum) >= 0.005);
              const showSuggestedChip =
                !sw.muted && !sw.pinned && (absEffDelta >= 0.8 || hasEffAdj);
              const trimDisabled = sw.pinned || sw.muted;

              // Lightroom Classic merge warning for this swatch
              const lrMergeTarget = (() => {
                if (activeLrMergePairs.length === 0 || sw.muted) return null;
                const pair = activeLrMergePairs.find(
                  (p) => p.swatchId === sw.id
                );
                if (!pair) return null;
                const targetIdx = swatches.findIndex(
                  (s) => s.id === pair.mergedIntoId
                );
                if (targetIdx < 0) return null;
                const targetSw = swatches[targetIdx];
                return {
                  pair,
                  targetNum: targetIdx + 1,
                  targetLabel: targetSw.label?.trim(),
                  deltaHDeg: (pair.distanceH * 360).toFixed(1),
                };
              })();

              // Opposite-direction bleed-risk warnings for this swatch
              const rowBleedRisks = (() => {
                if (activeBleedRiskPairs.length === 0 || sw.muted) return [];
                const seen = new Set<string>();
                const out: Array<{
                  pair: BleedRiskPair;
                  otherIdx: number;
                  myDelta: number;
                  otherDelta: number;
                }> = [];
                for (const pair of activeBleedRiskPairs) {
                  let otherId: string | null = null;
                  let myDelta = 0;
                  let otherDelta = 0;
                  if (pair.swatchAId === sw.id) {
                    otherId = pair.swatchBId;
                    myDelta = pair.deltaADeg;
                    otherDelta = pair.deltaBDeg;
                  } else if (pair.swatchBId === sw.id) {
                    otherId = pair.swatchAId;
                    myDelta = pair.deltaBDeg;
                    otherDelta = pair.deltaADeg;
                  }
                  if (!otherId || seen.has(otherId)) continue;
                  const otherIdx = swatches.findIndex((s) => s.id === otherId);
                  if (otherIdx < 0 || swatches[otherIdx].muted) continue;
                  seen.add(otherId);
                  out.push({ pair, otherIdx, myDelta, otherDelta });
                }
                return out;
              })();

              // Deduplicated collision badges for this swatch
              const rowCollisions = (() => {
                if (!collisions || sw.muted) return [];
                const byOther = new Map<
                  string,
                  { col: HueCollision; other: ExtractedSwatch; otherIdx: number }
                >();
                for (const col of collisions) {
                  if (col.swatchId !== sw.id) continue;
                  const otherIdx = swatches.findIndex(
                    (s) => s.id === col.collidesWithId
                  );
                  if (otherIdx < 0) continue;
                  const other = swatches[otherIdx];
                  if (other.muted) continue;
                  const existing = byOther.get(col.collidesWithId);
                  if (!existing || (col.isSkinRisk && !existing.col.isSkinRisk)) {
                    byOther.set(col.collidesWithId, { col, other, otherIdx });
                  }
                }
                return Array.from(byOther.values()).sort(
                  (a, b) => Number(b.col.isSkinRisk) - Number(a.col.isSkinRisk)
                );
              })();

              const overrideAnchorIdx = anchorOverrides?.[sw.id];
              const showAnchorSelector =
                !isReferenceMode &&
                !!harmony &&
                harmony.anchorRybHues.length > 1 &&
                !sw.pinned &&
                !sw.muted &&
                !!onOverrideSwatchAnchor;

              return (
                <motion.li
                  key={sw.id}
                  layout
                  initial={{ opacity: 0, y: 6, scale: 0.985 }}
                  animate={{
                    opacity: sw.muted ? 0.48 : hasFocus && !isFocused ? 0.62 : 1,
                    y: 0,
                    scale: 1,
                  }}
                  exit={{
                    opacity: 0,
                    scale: 0.97,
                    transition: { duration: 0.14 },
                  }}
                  transition={{
                    duration: 0.2,
                    delay: Math.min(index * 0.03, 0.15),
                    ease: [0.22, 1, 0.36, 1],
                    layout: { type: "spring", stiffness: 420, damping: 34 },
                  }}
                  onMouseEnter={() => onFocusSwatch(sw.id)}
                  onMouseLeave={() => onFocusSwatch(null)}
                  className={`group flex flex-col gap-1.5 rounded-[10px] border px-2 py-1.5 transition-colors duration-150 ${
                    isFocused
                      ? "border-white/[0.22] bg-[#2c2c2c]"
                      : "border-white/[0.07] bg-[#242424] hover:border-white/[0.12] hover:bg-[#282828]"
                  }`}
                >
                  {/* Primary row */}
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 shrink-0 text-center text-[10px] font-semibold text-[#737373] tabular-nums-data">
                      {index + 1}
                    </span>

                    {/* Before / After split swatch chip */}
                    <button
                      type="button"
                      onClick={() => onFocusSwatch(isFocused ? null : sw.id)}
                      title={`Original ${beforeHex} → Shifted ${afterHex}`}
                      className="relative h-7 w-8 shrink-0 overflow-hidden rounded-[6px] border border-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-transform duration-150 active:scale-95"
                    >
                      <span
                        className="absolute inset-y-0 left-0 w-1/2"
                        style={{ backgroundColor: beforeHex }}
                      />
                      <span
                        className="absolute inset-y-0 right-0 w-1/2"
                        style={{ backgroundColor: afterHex }}
                      />
                      <span
                        className="absolute inset-y-0 left-1/2 w-px -translate-x-px bg-black/35"
                        aria-hidden="true"
                      />
                    </button>

                    {/* Metadata + inline editable name */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {renamingId === sw.id ? (
                          <input
                            ref={renameInputRef}
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => handleCommitInlineRename(sw)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.stopPropagation();
                                handleCommitInlineRename(sw);
                              }
                              if (e.key === "Escape") {
                                e.stopPropagation();
                                setRenamingId(null);
                              }
                            }}
                            placeholder="Name swatch..."
                            maxLength={28}
                            aria-label="Swatch name"
                            className="h-[18px] min-w-0 flex-1 rounded-[4px] border border-white/[0.24] bg-[#181818] px-1.5 text-[10.5px] font-medium text-[#f0f0f0] focus:outline-none"
                          />
                        ) : trimmedLabel ? (
                          <>
                            {onRenameSwatch ? (
                              <button
                                type="button"
                                onClick={() => handleStartInlineRename(sw)}
                                title="Click to rename swatch"
                                className="min-w-0 cursor-text truncate text-left text-[11px] font-medium text-[#e5e5e5] transition-colors hover:text-white"
                              >
                                {trimmedLabel}
                              </button>
                            ) : (
                              <span className="min-w-0 truncate text-[11px] font-medium text-[#e5e5e5]">
                                {trimmedLabel}
                              </span>
                            )}
                            <span className="shrink-0 font-mono text-[9.5px] uppercase tracking-tight text-[#808080] slashed-zero-data">
                              {beforeHex}
                            </span>
                          </>
                        ) : onRenameSwatch ? (
                          <button
                            type="button"
                            onClick={() => handleStartInlineRename(sw)}
                            title="Click to name swatch"
                            className="cursor-text font-mono text-[11px] font-medium uppercase tracking-tight text-[#e5e5e5] slashed-zero-data transition-colors hover:text-white hover:underline hover:decoration-white/30 hover:underline-offset-2"
                          >
                            {beforeHex}
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] font-medium uppercase tracking-tight text-[#e5e5e5] slashed-zero-data">
                            {beforeHex}
                          </span>
                        )}

                        {renamingId !== sw.id && sw.isSkinTone && (() => {
                          const isConfirmed = sw.skinToneOverride === "skin";
                          const badgeLabel = isConfirmed ? "Skin" : "Skin?";
                          const badgeTitle = isConfirmed
                            ? "Marked as skin tone — click to unmark"
                            : "Auto-detected skin tone — click to confirm";
                          const badgeClass = isConfirmed
                            ? "shrink-0 rounded-[4px] border border-white/[0.24] bg-[#e5e5e5] px-1 py-[1px] text-[8.5px] font-semibold uppercase tracking-[0.06em] text-[#141414]"
                            : "shrink-0 rounded-[4px] border border-dashed border-white/[0.18] bg-[#2c2c2c] px-1 py-[1px] text-[8.5px] font-medium uppercase tracking-[0.06em] text-[#c8c8c8]";
                          return onToggleSkinTone ? (
                            <button
                              type="button"
                              onClick={() => onToggleSkinTone(sw.id)}
                              title={badgeTitle}
                              aria-label={badgeTitle}
                              className={`${badgeClass} cursor-pointer transition-opacity hover:opacity-85 active:scale-95`}
                            >
                              {badgeLabel}
                            </button>
                          ) : (
                            <span className={badgeClass}>{badgeLabel}</span>
                          );
                        })()}
                        {renamingId !== sw.id && sw.isCustom && (
                          <span className="shrink-0 rounded-[4px] border border-white/[0.18] bg-[#383838] px-1 py-[1px] text-[8.5px] font-medium uppercase tracking-[0.06em] text-[#f0f0f0]">
                            Custom
                          </span>
                        )}
                        {renamingId !== sw.id && !sw.isCustom && sw.isEdited && (
                          <span className="shrink-0 rounded-[4px] border border-white/[0.14] bg-[#333333] px-1 py-[1px] text-[8.5px] font-medium uppercase tracking-[0.06em] text-[#d4d4d4]">
                            Edited
                          </span>
                        )}
                        {renamingId !== sw.id &&
                          sw.isNeutralTint &&
                          !sw.isSkinTone &&
                          !sw.isCustom &&
                          !sw.isEdited && (
                            <span className="shrink-0 rounded-[4px] border border-white/[0.1] bg-[#2c2c2c] px-1 py-[1px] text-[8.5px] font-medium uppercase tracking-[0.06em] text-[#a8a8a8]">
                              Tint
                            </span>
                          )}
                      </div>
                      <div
                        className="flex min-w-0 items-center gap-1 text-[10px] text-[#8a8a8a] tabular-nums-data"
                        title={hueDetail}
                      >
                        <span className="truncate">{metaCue}</span>
                        {!sw.isCustom && (
                          <>
                            <span aria-hidden="true" className="shrink-0">
                              ·
                            </span>
                            <span className="shrink-0 text-[#737373]">
                              {areaPct}%
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Signed hue delta readout */}
                    <div className="min-w-[32px] text-right">
                      <RollingNumber
                        value={effectiveDelta}
                        signed
                        suffix="°"
                        precision={0}
                        instant={isDraggingStrength}
                        className={`text-[12px] font-medium ${
                          sw.muted || sw.pinned || absEffDelta < 0.8
                            ? "text-[#737373]"
                            : "text-[#e5e5e5]"
                        }`}
                      />
                    </div>

                    {/* Skin / Edit / Pin / Mute / Delete actions */}
                    <div className="flex shrink-0 items-center gap-[1px]">
                      {onToggleSkinTone && (
                        <button
                          type="button"
                          onClick={() => onToggleSkinTone(sw.id)}
                          aria-pressed={sw.isSkinTone}
                          aria-label={
                            sw.skinToneOverride === "skin"
                              ? "Unmark skin tone"
                              : sw.isSkinTone
                                ? "Confirm skin tone"
                                : "Mark as skin tone"
                          }
                          title={
                            sw.skinToneOverride === "skin"
                              ? "Marked as skin tone (click to unmark)"
                              : sw.isSkinTone
                                ? "Auto-detected skin tone (click to confirm)"
                                : "Mark as skin tone (protects hue and softens neighbors)"
                          }
                          className={`flex h-[20px] w-[20px] items-center justify-center rounded-[5px] border transition-all duration-150 active:scale-95 ${
                            sw.skinToneOverride === "skin"
                              ? "border-white/[0.24] bg-[#e5e5e5] text-[#141414]"
                              : sw.isSkinTone
                                ? "border-dashed border-white/[0.22] bg-[#333333] text-[#e5e5e5]"
                                : "border-transparent bg-transparent text-[#737373] hover:bg-white/[0.06] hover:text-[#d4d4d4]"
                          }`}
                        >
                          <User className="h-[11.5px] w-[11.5px]" strokeWidth={1.9} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleStartEdit(sw)}
                        aria-pressed={editingId === sw.id}
                        aria-label="Edit swatch"
                        title={
                          isReferenceMode
                            ? "Edit swatch color, name & depth"
                            : "Edit swatch color, name, anchor & depth"
                        }
                        className={`flex h-[20px] w-[20px] items-center justify-center rounded-[5px] border transition-all duration-150 active:scale-95 ${
                          editingId === sw.id
                            ? "border-white/[0.24] bg-[#363636] text-[#f5f5f5]"
                            : "border-transparent bg-transparent text-[#737373] hover:bg-white/[0.06] hover:text-[#d4d4d4]"
                        }`}
                      >
                        <Pencil className="h-[11px] w-[11px]" strokeWidth={1.8} />
                      </button>

                      <button
                        type="button"
                        onClick={() => onTogglePin(sw.id)}
                        aria-pressed={sw.pinned}
                        aria-label={sw.pinned ? "Unpin swatch" : "Pin swatch"}
                        title={
                          sw.pinned
                            ? "Unpin swatch (locked to 0° shift)"
                            : "Pin swatch (lock angle)"
                        }
                        className={`flex h-[20px] w-[20px] items-center justify-center rounded-[5px] border transition-all duration-150 active:scale-95 ${
                          sw.pinned
                            ? "border-white/[0.24] bg-[#e5e5e5] text-[#141414]"
                            : "border-transparent bg-transparent text-[#737373] hover:bg-white/[0.06] hover:text-[#d4d4d4]"
                        }`}
                      >
                        <MorphIcon
                          variant={sw.pinned ? "pinned" : "pin"}
                          size={11.5}
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleMute(sw.id)}
                        aria-pressed={sw.muted}
                        aria-label={sw.muted ? "Unmute swatch" : "Mute swatch"}
                        title={
                          sw.muted
                            ? "Unmute swatch"
                            : "Mute swatch (ignore in harmony)"
                        }
                        className={`flex h-[20px] w-[20px] items-center justify-center rounded-[5px] border transition-all duration-150 active:scale-95 ${
                          sw.muted
                            ? "border-white/[0.14] bg-[#333333] text-[#e5e5e5]"
                            : "border-transparent bg-transparent text-[#737373] hover:bg-white/[0.06] hover:text-[#d4d4d4]"
                        }`}
                      >
                        <MorphIcon
                          variant={sw.muted ? "eye-off" : "eye"}
                          size={11.5}
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (editingId === sw.id) setEditingId(null);
                          if (renamingId === sw.id) setRenamingId(null);
                          onRemoveSwatch(sw.id);
                        }}
                        aria-label="Delete swatch"
                        title="Delete swatch"
                        className="flex h-[20px] w-[20px] items-center justify-center rounded-[5px] text-[#737373] transition-all duration-150 hover:bg-white/[0.06] hover:text-[#f0f0f0] active:scale-95"
                      >
                        <X className="h-[11.5px] w-[11.5px]" strokeWidth={2} />
                      </button>
                    </div>
                  </div>

                  {/* Inline expand/edit drawer */}
                  <AnimatePresence initial={false}>
                    {editingId === sw.id && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        className="overflow-hidden"
                      >
                        <div className="flex flex-col gap-2 border-t border-white/[0.07] pl-5 pr-0.5 pt-2">
                          {onRenameSwatch && (
                            <div className="flex items-center gap-1.5">
                              <span className="w-[38px] shrink-0 text-[9.5px] font-medium uppercase tracking-[0.06em] text-[#737373]">
                                Name
                              </span>
                              <input
                                type="text"
                                value={editLabel}
                                onChange={(e) => setEditLabel(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.stopPropagation();
                                    handleCommitEdit(sw);
                                  }
                                  if (e.key === "Escape") {
                                    e.stopPropagation();
                                    if (pickingTargetId === sw.id) {
                                      onCancelPick?.();
                                    }
                                    setEditingId(null);
                                  }
                                }}
                                placeholder="e.g. Lantern, Balcony"
                                maxLength={28}
                                aria-label="Swatch label"
                                className="h-6 min-w-0 flex-1 rounded-[5px] border border-white/[0.1] bg-[#1a1a1a] px-2 text-[10.5px] text-[#e5e5e5] placeholder:text-[#5a5a5a] focus:border-white/[0.28] focus:outline-none"
                              />
                            </div>
                          )}

                          {/* Hex color & eyedropper edit row */}
                          <div className="flex items-center gap-1.5">
                            <label
                              className="relative h-6 w-6 shrink-0 cursor-pointer overflow-hidden rounded-[5px] border border-white/[0.18]"
                              style={{
                                backgroundColor: parseHexToRgb(editHex)
                                  ? rgbToHex(parseHexToRgb(editHex)!)
                                  : beforeHex,
                              }}
                            >
                              <input
                                type="color"
                                value={
                                  parseHexToRgb(editHex)
                                    ? rgbToHex(parseHexToRgb(editHex)!)
                                    : beforeHex
                                }
                                onChange={(e) => setEditHex(e.target.value)}
                                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                                aria-label="Pick replacement swatch color"
                              />
                            </label>
                            <input
                              type="text"
                              value={editHex}
                              onChange={(e) => setEditHex(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.stopPropagation();
                                  handleCommitEdit(sw);
                                }
                                if (e.key === "Escape") {
                                  e.stopPropagation();
                                  if (pickingTargetId === sw.id) {
                                    onCancelPick?.();
                                  }
                                  setEditingId(null);
                                }
                              }}
                              placeholder="#RRGGBB"
                              className="h-6 min-w-0 flex-1 rounded-[5px] border border-white/[0.12] bg-[#1a1a1a] px-2 font-mono text-[10.5px] uppercase text-[#e5e5e5] slashed-zero-data focus:border-white/[0.3] focus:outline-none"
                            />
                            {canPickFromImage && (
                              <button
                                type="button"
                                onClick={() => onStartPickForSwatch(sw.id)}
                                aria-pressed={pickingTargetId === sw.id}
                                title="Pick replacement color from photo"
                                aria-label="Pick replacement color from photo"
                                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border transition-colors duration-150 active:scale-95 ${
                                  pickingTargetId === sw.id
                                    ? "border-white/[0.3] bg-[#e5e5e5] text-[#141414]"
                                    : "border-white/[0.12] bg-[#1f1f1f] text-[#b5b5b5] hover:bg-[#2d2d2d] hover:text-[#f0f0f0]"
                                }`}
                              >
                                <Pipette className="h-3 w-3" strokeWidth={1.8} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (pickingTargetId === sw.id) {
                                  onCancelPick?.();
                                }
                                setEditingId(null);
                              }}
                              className="h-6 rounded-[5px] px-1.5 text-[10px] text-[#8a8a8a] hover:text-[#e5e5e5]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={!parseHexToRgb(editHex)}
                              onClick={() => handleCommitEdit(sw)}
                              className="btn-primary-neutral h-6 rounded-[5px] px-2 text-[10px] font-semibold"
                            >
                              Save
                            </button>
                          </div>

                          {/* Per-swatch target anchor override (Harmony mode only) */}
                          {showAnchorSelector && harmony && (
                            <div className="flex items-center justify-between gap-2 pt-0.5">
                              <span className="text-[9.5px] font-medium uppercase tracking-[0.06em] text-[#737373]">
                                Anchor
                              </span>
                              <div
                                className="flex flex-wrap items-center gap-1"
                                role="group"
                                aria-label="Target harmony anchor"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOverrideSwatchAnchor(sw.id, null)
                                  }
                                  aria-pressed={overrideAnchorIdx === undefined}
                                  className={`h-[20px] rounded-[5px] border px-1.5 text-[9.5px] font-medium transition-colors duration-150 active:scale-95 ${
                                    overrideAnchorIdx === undefined
                                      ? "border-white/[0.26] bg-[#363636] text-[#f0f0f0]"
                                      : "border-white/[0.08] bg-[#1b1b1b] text-[#8a8a8a] hover:border-white/[0.18] hover:text-[#d4d4d4]"
                                  }`}
                                >
                                  Auto
                                </button>
                                {harmony.anchorRybHues.map((anchorRyb, idx) => {
                                  const isExplicit = overrideAnchorIdx === idx;
                                  const isResolved =
                                    overrideAnchorIdx === undefined &&
                                    shift?.targetAnchorIndex === idx;
                                  const anchorStd =
                                    harmony.anchorStdHues?.[idx] ??
                                    fromRybHue(anchorRyb);
                                  const anchorName = upperFirst(
                                    getHueName(anchorStd)
                                  );
                                  const dotHex = rybHueToHex(anchorRyb);
                                  return (
                                    <button
                                      key={`${sw.id}-anc-${idx}`}
                                      type="button"
                                      onClick={() =>
                                        onOverrideSwatchAnchor(sw.id, idx)
                                      }
                                      aria-pressed={isExplicit}
                                      aria-label={`Target anchor ${idx + 1}: ${anchorName}`}
                                      title={
                                        isResolved
                                          ? `Auto → ${anchorName} (${Math.round(anchorStd)}°)`
                                          : `Snap to ${anchorName} (${Math.round(anchorStd)}°)`
                                      }
                                      className={`flex h-[20px] w-[20px] items-center justify-center rounded-[5px] border transition-all duration-150 active:scale-95 ${
                                        isExplicit
                                          ? "border-white/[0.38] bg-[#363636] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                                          : isResolved
                                            ? "border-white/[0.22] bg-[#2a2a2a]"
                                            : "border-white/[0.08] bg-[#1b1b1b] hover:border-white/[0.2]"
                                      }`}
                                    >
                                      <span
                                        className={`h-2.5 w-2.5 rounded-full ${
                                          isExplicit
                                            ? "ring-1 ring-white/75"
                                            : isResolved
                                              ? "ring-1 ring-white/35"
                                              : "border border-black/35"
                                        }`}
                                        style={{ backgroundColor: dotHex }}
                                        aria-hidden="true"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Minimal Sat / Lum micro-sliders for depth/recede tuning */}
                          {onSwatchAdjustmentChange && (
                            <div
                              title={
                                trimDisabled
                                  ? sw.muted
                                    ? "Unmute swatch to adjust depth/recede tuning"
                                    : "Unpin swatch to adjust depth/recede tuning"
                                  : "Scaled by Strength"
                              }
                              className={`flex flex-col gap-1.5 rounded-[7px] border border-white/[0.06] bg-[#1c1c1c] px-2 py-1.5 ${
                                trimDisabled ? "opacity-55" : ""
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-[9px] font-medium uppercase tracking-[0.06em] text-[#737373]">
                                  Tone Trim
                                </span>
                                {trimDisabled ? (
                                  <span className="text-[9px] text-[#6e6e6e]">
                                    {sw.muted ? "Muted" : "Pinned"}
                                  </span>
                                ) : (
                                  hasAnyTrim && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onSwatchAdjustmentChange(sw.id, {
                                          deltaSat: 0,
                                          deltaLum: 0,
                                        })
                                      }
                                      className="rounded-[4px] px-1 text-[9px] font-medium text-[#a3a3a3] transition-colors hover:bg-white/[0.08] hover:text-[#f0f0f0]"
                                    >
                                      Reset
                                    </button>
                                  )
                                )}
                              </div>

                              {/* Saturation */}
                              <div className="flex items-center gap-2">
                                <label
                                  htmlFor={`sat-${sw.id}`}
                                  className="w-8 shrink-0 text-[9.5px] text-[#9a9a9a]"
                                >
                                  Sat
                                </label>
                                <div className="relative flex flex-1 items-center">
                                  <span
                                    className="pointer-events-none absolute left-1/2 top-1/2 h-2 w-px -translate-x-px -translate-y-1/2 bg-white/[0.22]"
                                    aria-hidden="true"
                                  />
                                  <input
                                    id={`sat-${sw.id}`}
                                    type="range"
                                    min={-100}
                                    max={100}
                                    step={1}
                                    disabled={trimDisabled}
                                    value={satPct}
                                    onChange={(e) =>
                                      onSwatchAdjustmentChange(sw.id, {
                                        deltaSat: Number(e.target.value) / 100,
                                        deltaLum: adj.deltaLum,
                                      })
                                    }
                                    className={MICRO_SLIDER_CLASS}
                                  />
                                </div>
                                <span
                                  className={`w-7 shrink-0 text-right font-mono text-[9.5px] tabular-nums-data ${
                                    satPct === 0 ? "text-[#6e6e6e]" : "text-[#e5e5e5]"
                                  }`}
                                >
                                  {formatSignedPct(satPct)}
                                </span>
                              </div>

                              {/* Luminance */}
                              <div className="flex items-center gap-2">
                                <label
                                  htmlFor={`lum-${sw.id}`}
                                  className="w-8 shrink-0 text-[9.5px] text-[#9a9a9a]"
                                >
                                  Lum
                                </label>
                                <div className="relative flex flex-1 items-center">
                                  <span
                                    className="pointer-events-none absolute left-1/2 top-1/2 h-2 w-px -translate-x-px -translate-y-1/2 bg-white/[0.22]"
                                    aria-hidden="true"
                                  />
                                  <input
                                    id={`lum-${sw.id}`}
                                    type="range"
                                    min={-100}
                                    max={100}
                                    step={1}
                                    disabled={trimDisabled}
                                    value={lumPct}
                                    onChange={(e) =>
                                      onSwatchAdjustmentChange(sw.id, {
                                        deltaSat: adj.deltaSat,
                                        deltaLum: Number(e.target.value) / 100,
                                      })
                                    }
                                    className={MICRO_SLIDER_CLASS}
                                  />
                                </div>
                                <span
                                  className={`w-7 shrink-0 text-right font-mono text-[9.5px] tabular-nums-data ${
                                    lumPct === 0 ? "text-[#6e6e6e]" : "text-[#e5e5e5]"
                                  }`}
                                >
                                  {formatSignedPct(lumPct)}
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Suggested hue move sub-row */}
                  <div className="flex items-center justify-between gap-2 pl-5 pr-0.5 text-[10px]">
                    <span
                      className={`inline-flex min-w-0 items-center gap-1 truncate ${
                        move.tone === "aligned"
                          ? "text-[#9a9a9a]"
                          : move.tone === "strong"
                            ? "font-medium text-[#e5e5e5]"
                            : move.tone === "moderate"
                              ? "text-[#d4d4d4]"
                              : move.tone === "subtle"
                                ? "text-[#b5b5b5]"
                                : "text-[#6e6e6e]"
                      }`}
                      title={move.text}
                    >
                      {move.tone === "aligned" && (
                        <Check className="h-2.5 w-2.5 shrink-0" strokeWidth={2.5} />
                      )}
                      <span className="truncate">{move.text}</span>
                    </span>

                    {showSuggestedChip && (
                      <button
                        type="button"
                        onClick={() => handleCopySuggested(sw.id, afterHex)}
                        title={`Copy suggested color ${afterHex}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-[4px] border border-white/[0.08] bg-[#1c1c1c] px-1.5 py-[1px] font-mono text-[9.5px] uppercase text-[#c8c8c8] slashed-zero-data transition-colors duration-150 hover:border-white/[0.2] hover:text-[#f5f5f5] active:scale-95"
                      >
                        <span
                          className="h-2 w-2 rounded-[2px] border border-white/[0.18]"
                          style={{ backgroundColor: afterHex }}
                          aria-hidden="true"
                        />
                        {copiedId === sw.id ? "Copied" : afterHex}
                      </button>
                    )}
                  </div>

                  {/* Bleed-risk, LR merge & hue-collision warning badges */}
                  {(rowBleedRisks.length > 0 ||
                    rowCollisions.length > 0 ||
                    lrMergeTarget) && (
                    <div className="flex flex-wrap gap-1 pl-5 pr-0.5">
                      {rowBleedRisks.map(({ pair, otherIdx, myDelta, otherDelta }) => {
                        const dist = Math.round(pair.distanceDeg);
                        return (
                          <span
                            key={`bleed-${sw.id}-${otherIdx}`}
                            title={`Shifts #${index + 1} (${formatSignedDeg(myDelta)}) vs #${otherIdx + 1} (${formatSignedDeg(otherDelta)}), ${pair.diffDeg.toFixed(1)}° apart. Use a local mask in Lightroom.`}
                            className="inline-flex max-w-full items-center gap-1 rounded-[5px] border border-white/[0.16] bg-[#1c1c1c] px-1.5 py-[2px] text-[9.5px] leading-tight text-[#d4d4d4]"
                          >
                            <AlertTriangle
                              className="h-2.5 w-2.5 shrink-0 text-[#c8c8c8]"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span className="truncate tabular-nums-data">
                              Shifts opposite #{otherIdx + 1} ({dist}° apart) — use local mask
                            </span>
                          </span>
                        );
                      })}

                      {lrMergeTarget && (
                        <span
                          title={`Lightroom Classic merges swatches within ~9° hue, 12% sat, and 12% lum${lrMergeTarget.targetLabel ? ` (target: '${lrMergeTarget.targetLabel}')` : ""}`}
                          className="inline-flex max-w-full items-center gap-1 rounded-[5px] border border-white/[0.12] bg-[#1c1c1c] px-1.5 py-[2px] text-[9.5px] leading-tight text-[#c4c4c4]"
                        >
                          <GitMerge
                            className="h-2.5 w-2.5 shrink-0 text-[#a3a3a3]"
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          <span className="truncate tabular-nums-data">
                            LR merges into #{lrMergeTarget.targetNum} (ΔH{" "}
                            {lrMergeTarget.deltaHDeg}°)
                          </span>
                        </span>
                      )}

                      {rowCollisions.map(({ col, other, otherIdx }) => {
                        const otherLabel = other.label?.trim();
                        const badgeText = col.isSkinRisk
                          ? otherLabel
                            ? `Near '${otherLabel}' (Skin) · use local mask`
                            : "Near Skin · use local mask"
                          : otherLabel
                            ? `Overlaps '${otherLabel}' · use local mask`
                            : `Overlaps #${otherIdx + 1} · use local mask`;
                        return (
                          <span
                            key={`${col.swatchId}-${col.collidesWithId}`}
                            title={`${Math.round(col.distanceDeg)}° apart on the color wheel. Use a local mask in Lightroom.`}
                            className="inline-flex max-w-full items-center gap-1 rounded-[5px] border border-white/[0.12] bg-[#1c1c1c] px-1.5 py-[2px] text-[9.5px] leading-tight text-[#c8c8c8]"
                          >
                            <AlertTriangle
                              className="h-2.5 w-2.5 shrink-0 text-[#a3a3a3]"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span className="truncate">{badgeText}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}

      {/* Tone Tints compact summary strip */}
      {showToneSamples && toneSamples && (
        <div
          className={`grid gap-1.5 pt-0.5 ${
            toneSamples.length <= 1
              ? "grid-cols-1"
              : toneSamples.length === 2
                ? "grid-cols-2"
                : "grid-cols-3"
          }`}
          aria-label="Tone tints summary"
        >
          {toneSamples.slice(0, 3).map((sample) => {
            const rawHex = rgbToHex(sample.rgb);
            const pureHex = sample.isNeutral
              ? "#525252"
              : rgbToHex(hslToRgb(sample.stdHue, 0.72, 0.56));
            const titleLabel = sample.label || TONE_LABELS[sample.id];
            const castText = formatToneCast(sample);
            return (
              <div
                key={sample.id}
                title={`${titleLabel}: ${sample.castDetail} (${rawHex})`}
                className={`flex min-w-0 flex-col gap-1 rounded-[8px] border border-white/[0.07] bg-[#1e1e1e] px-2 py-1.5 ${
                  sample.pixelCount <= 0 ? "opacity-50" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[9px] font-medium uppercase tracking-[0.06em] text-[#8a8a8a]">
                    {titleLabel}
                  </span>
                  <span
                    className="flex shrink-0 items-center gap-[3px]"
                    aria-hidden="true"
                  >
                    <span
                      className="h-2 w-2 rounded-full border border-white/[0.16]"
                      style={{ backgroundColor: rawHex }}
                    />
                    <span
                      className="h-2 w-2 rounded-full border border-black/35"
                      style={{ backgroundColor: pureHex }}
                    />
                  </span>
                </div>
                <span className="truncate text-[9.5px] leading-tight text-[#c8c8c8]">
                  {castText}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Missing-anchor callout card (Harmony mode only) */}
      {showMissingAnchors && (
        <div
          className="rounded-[10px] border border-white/[0.08] bg-[#1c1c1c] px-2.5 py-2"
          aria-label="Missing harmony anchors"
        >
          <div className="flex items-start gap-2">
            <div
              className="mt-[3px] flex shrink-0 items-center -space-x-1"
              aria-hidden="true"
            >
              {missingAnchors.map((m) => (
                <span
                  key={`miss-${m.anchorIndex}`}
                  className="h-2.5 w-2.5 rounded-full border border-dashed border-white/[0.45] opacity-85"
                  style={{
                    backgroundColor: rybHueToHex(m.anchorRybHue, 0.65, 0.52),
                  }}
                />
              ))}
            </div>
            <p className="min-w-0 flex-1 text-[10px] leading-[1.4] text-[#b5b5b5]">
              {formatMissingAnchorCallout(missingAnchors)}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
