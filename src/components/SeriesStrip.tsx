import { useState, type WheelEvent } from "react";
import { Check, ChevronDown, ChevronUp, Plus, Star, X } from "lucide-react";
import { rgbToHex } from "../engine/colorSpace";
import type { SeriesFrame } from "../types/contract";

export interface SeriesStripProps {
  frames: SeriesFrame[];
  activeFrameId: string | null;
  filter: "all" | "outliers";
  onFilterChange: (filter: "all" | "outliers") => void;
  onSelectFrame: (id: string) => void;
  onSetHero: (id: string) => void;
  onToggleInclude: (id: string) => void;
  onRemoveFrame?: (id: string) => void;
  onAddPhotos?: () => void;
  onApplyOutliers?: () => void;
  onApplyAll?: () => void;
  isBatchMode?: boolean;
  isExporting?: boolean;
}

function formatSkinDriftTag(frame: SeriesFrame): string | null {
  const drift = frame.skinDrift;
  if (!drift || !drift.isDrifting) return null;
  if (Math.abs(drift.deltaHueDeg) >= 1) {
    const sign = drift.deltaHueDeg >= 0 ? "+" : "";
    return `Skin ${sign}${Math.round(drift.deltaHueDeg)}°`;
  }
  const satSign = drift.deltaSatPct >= 0 ? "+" : "";
  return `Skin ${satSign}${Math.round(drift.deltaSatPct)}%`;
}

function buildFrameTitle(frame: SeriesFrame): string {
  const parts: string[] = [frame.label];
  if (frame.isHero) parts.push("Hero");
  parts.push(
    frame.tooLittleColor
      ? "Low color (neutral)"
      : `${Math.round(frame.matchPct)}% match`
  );
  if (frame.isOutlier) parts.push("Outlier");
  if (frame.skinDrift?.summary) parts.push(frame.skinDrift.summary);
  if (!frame.includedForApply) parts.push("Skipped");
  return parts.join(" · ");
}

export function SeriesStrip({
  frames,
  activeFrameId,
  filter,
  onFilterChange,
  onSelectFrame,
  onSetHero,
  onToggleInclude,
  onRemoveFrame,
  onAddPhotos,
  onApplyOutliers,
  onApplyAll,
  isBatchMode = false,
  isExporting = false,
}: SeriesStripProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (frames.length === 0) return null;

  const outlierCount = frames.filter((f) => f.isOutlier).length;
  const includedCount = frames.filter(
    (f) => f.includedForApply && !f.tooLittleColor
  ).length;
  const includedOutlierCount = frames.filter(
    (f) => f.isOutlier && !f.isHero && f.includedForApply && !f.tooLittleColor
  ).length;

  const visibleFrames =
    filter === "outliers" ? frames.filter((f) => f.isOutlier) : frames;

  const handleStripWheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  };

  return (
    <section
      aria-label="Series filmstrip"
      className="shrink-0 border-t border-white/[0.08] bg-[#181818] select-none"
    >
      {/* Compact 28px header bar */}
      <div
        className={`flex h-7 items-center justify-between gap-2 bg-[#1e1e1e] px-2.5 ${
          collapsed ? "" : "border-b border-white/[0.07]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand series strip" : "Collapse series strip"}
            title={collapsed ? "Expand series strip" : "Collapse series strip"}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[#9a9a9a] transition-colors duration-100 hover:bg-white/[0.07] hover:text-[#e5e5e5] active:scale-95"
          >
            {collapsed ? (
              <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.8} />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.8} />
            )}
          </button>

          <span className="shrink-0 text-[11px] font-medium text-[#d4d4d4] tabular-nums-data">
            Series · {frames.length} {frames.length === 1 ? "frame" : "frames"}
          </span>

          <span
            className={`shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium leading-tight tabular-nums-data ${
              outlierCount > 0
                ? "border border-white/[0.24] bg-white/[0.1] text-[#f0f0f0]"
                : "border border-white/[0.07] bg-transparent text-[#737373]"
            }`}
          >
            {outlierCount} {outlierCount === 1 ? "outlier" : "outliers"}
          </span>

          <div
            className="flex shrink-0 items-center rounded-[5px] border border-white/[0.08] bg-[#161616] p-[1px]"
            role="group"
            aria-label="Filter series frames"
          >
            {(
              [
                { id: "all", label: "All" },
                { id: "outliers", label: "Outliers" },
              ] as const
            ).map((opt) => {
              const active = filter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onFilterChange(opt.id)}
                  aria-pressed={active}
                  className={`h-[18px] rounded-[4px] px-2 text-[10px] font-medium transition-colors duration-100 ${
                    active
                      ? "bg-[#323232] text-[#f0f0f0]"
                      : "text-[#808080] hover:text-[#c8c8c8]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onAddPhotos && (
            <button
              type="button"
              onClick={onAddPhotos}
              className="inline-flex h-5 items-center gap-1 rounded-[5px] border border-white/[0.1] bg-[#262626] px-2 text-[10px] font-medium text-[#d4d4d4] transition-colors duration-100 hover:bg-[#303030] hover:text-[#f0f0f0] active:scale-95"
            >
              <Plus className="h-3 w-3" strokeWidth={2} />
              Add
            </button>
          )}

          {isBatchMode ? (
            <>
              {onApplyOutliers && (
                <button
                  type="button"
                  disabled={isExporting || includedOutlierCount === 0}
                  onClick={onApplyOutliers}
                  className={`inline-flex h-5 items-center rounded-[5px] border px-2 text-[10px] font-medium transition-colors duration-100 active:scale-95 ${
                    isExporting || includedOutlierCount === 0
                      ? "cursor-not-allowed border-white/[0.06] bg-transparent text-[#525252]"
                      : "border-white/[0.14] bg-[#2a2a2a] text-[#e5e5e5] hover:bg-[#363636]"
                  }`}
                >
                  {isExporting ? "Applying…" : "Apply Outliers"}
                </button>
              )}
              {onApplyAll && (
                <button
                  type="button"
                  disabled={isExporting || includedCount === 0}
                  onClick={onApplyAll}
                  className={`inline-flex h-5 items-center rounded-[5px] px-2 text-[10px] font-semibold transition-colors duration-100 active:scale-95 ${
                    isExporting || includedCount === 0
                      ? "cursor-not-allowed bg-[#2a2a2a] text-[#5e5e5e]"
                      : "btn-primary-neutral hover:bg-[#f2f2f2]"
                  }`}
                >
                  {isExporting ? "Applying…" : "Apply All"}
                </button>
              )}
            </>
          ) : (
            onApplyAll && (
              <button
                type="button"
                disabled={isExporting || includedCount === 0}
                onClick={onApplyAll}
                className={`inline-flex h-5 items-center rounded-[5px] px-2 text-[10px] font-semibold transition-colors duration-100 active:scale-95 ${
                  isExporting || includedCount === 0
                    ? "cursor-not-allowed bg-[#2a2a2a] text-[#5e5e5e]"
                    : "btn-primary-neutral hover:bg-[#f2f2f2]"
                }`}
              >
                {isExporting ? "Exporting…" : "Export .XMP Set"}
              </button>
            )
          )}
        </div>
      </div>

      {/* Collapsible horizontal filmstrip (~68px body -> ~96px total with 28px header) */}
      {!collapsed && (
        <div
          role="listbox"
          aria-label="Series frames"
          onWheel={handleStripWheel}
          className="flex h-[68px] items-center gap-1.5 overflow-x-auto overflow-y-hidden px-2.5 py-1.5"
        >
          {visibleFrames.length === 0 ? (
            <div className="flex w-full items-center justify-center gap-2 text-[11px] text-[#737373]">
              <span>No outliers. All frames match the hero palette.</span>
              <button
                type="button"
                onClick={() => onFilterChange("all")}
                className="font-medium text-[#b5b5b5] underline underline-offset-2 transition-colors hover:text-[#e5e5e5]"
              >
                Show all
              </button>
            </div>
          ) : (
            visibleFrames.map((frame) => {
              const isActive = frame.id === activeFrameId;
              const matchRounded = Math.round(frame.matchPct);
              const isLowMatch = !frame.tooLittleColor && matchRounded < 75;
              const skinTag = formatSkinDriftTag(frame);
              const hueDots = frame.swatches
                .filter((s) => !s.muted)
                .slice(0, 4);

              return (
                <div
                  key={frame.id}
                  role="option"
                  tabIndex={0}
                  aria-selected={isActive}
                  title={buildFrameTitle(frame)}
                  onClick={() => onSelectFrame(frame.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectFrame(frame.id);
                    }
                  }}
                  className={`group relative h-[56px] w-[92px] shrink-0 cursor-pointer overflow-hidden rounded-[6px] bg-[#111111] transition-all duration-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/80 ${
                    isActive
                      ? "ring-1 ring-[#f0f0f0] shadow-[0_0_0_1px_rgba(0,0,0,0.65),0_2px_10px_rgba(0,0,0,0.5)]"
                      : "ring-1 ring-white/[0.1] hover:ring-white/[0.32]"
                  }`}
                >
                  {/* Thumbnail image */}
                  {frame.thumbUrl ? (
                    <img
                      src={frame.thumbUrl}
                      alt={frame.label}
                      draggable={false}
                      className={`h-full w-full object-cover transition-opacity duration-150 ${
                        frame.includedForApply ? "opacity-100" : "opacity-40"
                      }`}
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-[#222222] text-[9px] text-[#666666]">
                      No preview
                    </div>
                  )}

                  {/* Top-left Hero star badge / button */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSetHero(frame.id);
                    }}
                    aria-label={
                      frame.isHero
                        ? `${frame.label} is hero frame`
                        : `Set ${frame.label} as hero frame`
                    }
                    aria-pressed={frame.isHero}
                    title={
                      frame.isHero
                        ? "Hero frame (palette locked)"
                        : "Set as Hero & lock palette"
                    }
                    className={`absolute top-1 left-1 flex h-[15px] w-[15px] items-center justify-center rounded-[4px] transition-all duration-100 active:scale-90 ${
                      frame.isHero
                        ? "bg-[#f0f0f0] text-[#141414] shadow-[0_1px_3px_rgba(0,0,0,0.55)]"
                        : "bg-[#141414]/65 text-[#b5b5b5] opacity-0 backdrop-blur-[2px] hover:bg-[#141414]/90 hover:text-[#f5f5f5] group-hover:opacity-100 focus-visible:opacity-100"
                    }`}
                  >
                    <Star
                      className="h-2.5 w-2.5"
                      strokeWidth={2}
                      fill={frame.isHero ? "currentColor" : "none"}
                    />
                  </button>

                  {/* Optional top-center remove button (standalone only) */}
                  {onRemoveFrame && !isBatchMode && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveFrame(frame.id);
                      }}
                      aria-label={`Remove ${frame.label} from series`}
                      title="Remove from series"
                      className="absolute top-1 left-1/2 flex h-[14px] w-[14px] -translate-x-1/2 items-center justify-center rounded-full bg-[#141414]/78 text-[#b5b5b5] opacity-0 transition-opacity duration-100 hover:bg-[#141414] hover:text-[#f5f5f5] group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" strokeWidth={2.2} />
                    </button>
                  )}

                  {/* Top-right include/exclude batch toggle */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleInclude(frame.id);
                    }}
                    aria-label={
                      frame.includedForApply
                        ? `Exclude ${frame.label} from batch apply`
                        : `Include ${frame.label} in batch apply`
                    }
                    aria-pressed={frame.includedForApply}
                    title={
                      frame.includedForApply
                        ? "Included in apply (click to skip)"
                        : "Skipped in apply (click to include)"
                    }
                    className={`absolute top-1 right-1 flex h-[15px] w-[15px] items-center justify-center rounded-[4px] border transition-colors duration-100 active:scale-90 ${
                      frame.includedForApply
                        ? "border-white/70 bg-[#e5e5e5] text-[#141414] shadow-[0_1px_3px_rgba(0,0,0,0.45)]"
                        : "border-white/45 bg-[#141414]/72 text-transparent hover:border-white/80"
                    }`}
                  >
                    <Check className="h-2.5 w-2.5" strokeWidth={2.6} />
                  </button>

                  {/* Skin-drift micro badge */}
                  {skinTag && (
                    <span
                      title={frame.skinDrift?.summary}
                      className="pointer-events-none absolute right-1 bottom-[18px] rounded-[3px] border border-white/[0.24] bg-[#141414]/90 px-1 py-[1px] font-mono text-[8px] leading-none font-medium text-[#f5f5f5] tabular-nums-data"
                    >
                      {skinTag}
                    </span>
                  )}

                  {/* Bottom micro-row: up to 4 dominant hue dots + matchPct badge */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-[17px] items-center justify-between gap-1 bg-gradient-to-t from-black/88 via-black/62 to-transparent px-1">
                    <div className="flex items-center gap-[2.5px]">
                      {hueDots.map((sw) => (
                        <span
                          key={sw.id}
                          className="h-[6px] w-[6px] rounded-full ring-1 ring-black/65"
                          style={{ backgroundColor: rgbToHex(sw.rgb) }}
                        />
                      ))}
                    </div>

                    <span
                      className={`rounded-[3px] px-1 py-[0.5px] font-mono text-[8.5px] leading-tight tabular-nums-data ${
                        frame.tooLittleColor
                          ? "text-[#808080]"
                          : isLowMatch
                            ? "bg-[#f0f0f0] font-semibold text-[#141414]"
                            : "font-medium text-[#c2c2c2]"
                      }`}
                    >
                      {frame.tooLittleColor ? "—" : `${matchRounded}%`}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
