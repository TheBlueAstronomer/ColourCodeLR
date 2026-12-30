import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Eye, Image as ImageIcon, Upload, X } from "lucide-react";
import { rgbToHex } from "../engine/colorSpace";
import type {
  MissingRefHue,
  ReferenceProfile,
  ZoneTintGap,
} from "../types/contract";

export interface ReferenceMatchCardProps {
  reference: ReferenceProfile | null;
  referenceThumbUrl: string | null;
  isActive: boolean;
  onToggleActive: (active: boolean) => void;
  onLoadFile: (file: File) => void;
  onClear: () => void;
  disabled?: boolean;
  onPeekRefStart?: () => void;
  onPeekRefEnd?: () => void;
  zoneTintGaps?: ZoneTintGap[];
  missingRefHues?: MissingRefHue[];
}

const IMAGE_EXT_RE = /\.(avif|bmp|gif|jpe?g|png|tiff?|webp)$/i;

function isImageFile(file: File | null | undefined): file is File {
  if (!file) return false;
  if (file.type && file.type.startsWith("image/")) return true;
  return IMAGE_EXT_RE.test(file.name);
}

export function ReferenceMatchCard({
  reference,
  referenceThumbUrl,
  isActive,
  onToggleActive,
  onLoadFile,
  onClear,
  disabled = false,
  onPeekRefStart,
  onPeekRefEnd,
  zoneTintGaps,
  missingRefHues,
}: ReferenceMatchCardProps) {
  const reducedMotion = useReducedMotion();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const peekingRef = useRef(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isPeeking, setIsPeeking] = useState(false);

  const canPeek = Boolean(reference && (onPeekRefStart || onPeekRefEnd) && !disabled);

  const endPeek = () => {
    if (!peekingRef.current) return;
    peekingRef.current = false;
    setIsPeeking(false);
    onPeekRefEnd?.();
  };

  useEffect(() => {
    if (disabled || !reference) {
      endPeek();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, reference]);

  useEffect(() => {
    return () => {
      if (peekingRef.current) {
        peekingRef.current = false;
        onPeekRefEnd?.();
      }
    };
  }, [onPeekRefEnd]);

  const openPicker = () => {
    if (disabled) return;
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.currentTarget.value = "";
    if (isImageFile(file)) {
      onLoadFile(file);
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLElement>) => {
    if (disabled) return;
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (disabled) return;
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent<HTMLElement>) => {
    if (disabled) return;
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingOver(false);

    const file = Array.from(e.dataTransfer.files).find(isImageFile);
    if (file) {
      onLoadFile(file);
    }
  };

  const handleLocalPaste = (e: React.ClipboardEvent<HTMLElement>) => {
    if (disabled) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    let imageFile = files.find(isImageFile) ?? null;

    if (!imageFile && e.clipboardData?.items) {
      for (const item of Array.from(e.clipboardData.items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const candidate = item.getAsFile();
          if (isImageFile(candidate)) {
            imageFile = candidate;
            break;
          }
        }
      }
    }

    if (imageFile) {
      e.preventDefault();
      e.stopPropagation();
      onLoadFile(imageFile);
    }
  };

  const handlePeekPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!canPeek || e.button !== 0) return;
    e.preventDefault();
    peekingRef.current = true;
    setIsPeeking(true);
    onPeekRefStart?.();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors in synthetic test environments
    }
  };

  const handlePeekPointerEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors when capture is already lost
      }
    }
    endPeek();
  };

  const previewSwatches = reference ? reference.swatches.slice(0, 6) : [];
  const hasZoneGaps = Boolean(zoneTintGaps && zoneTintGaps.length > 0);
  const hasMissingRefHues = Boolean(missingRefHues && missingRefHues.length > 0);

  return (
    <section
      aria-label="Reference Match"
      tabIndex={-1}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onPaste={handleLocalPaste}
      className={`flex flex-col gap-2 rounded-[10px] border p-2.5 outline-none transition-colors duration-150 focus-within:border-white/[0.16] ${
        isDraggingOver
          ? "border-white/[0.38] bg-[#2a2a2a]"
          : "border-white/[0.08] bg-[#1e1e1e]"
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileInputChange}
      />

      {/* Card header */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#a3a3a3]">
          Reference Match
        </span>

        {reference && (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              role="switch"
              aria-checked={isActive}
              aria-label="Enable reference match"
              disabled={disabled}
              onClick={() => onToggleActive(!isActive)}
              className={`relative inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full border transition-colors duration-150 ${
                disabled
                  ? "cursor-not-allowed border-white/[0.06] bg-[#222222] opacity-45"
                  : isActive
                    ? "border-white/[0.28] bg-[#e5e5e5]"
                    : "border-white/[0.12] bg-[#2a2a2a] hover:border-white/[0.2]"
              }`}
            >
              <motion.span
                layout={!reducedMotion}
                transition={
                  reducedMotion
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 520, damping: 34 }
                }
                className={`h-[10px] w-[10px] rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.45)] ${
                  isActive ? "ml-[14px] bg-[#141414]" : "ml-[2px] bg-[#9a9a9a]"
                }`}
              />
            </button>

            <button
              type="button"
              disabled={disabled}
              onClick={onClear}
              title="Clear reference image"
              aria-label="Clear reference"
              className={`flex h-5 w-5 items-center justify-center rounded-[5px] text-[#8a8a8a] transition-colors ${
                disabled
                  ? "cursor-not-allowed opacity-45"
                  : "hover:bg-white/[0.08] hover:text-[#f0f0f0] active:scale-95"
              }`}
            >
              <X className="h-3 w-3" strokeWidth={2} />
            </button>
          </div>
        )}
      </div>

      {!reference ? (
        <button
          type="button"
          disabled={disabled}
          onClick={openPicker}
          className={`flex w-full flex-col items-center justify-center gap-1 rounded-[8px] border border-dashed px-3 py-3 text-center transition-colors duration-150 ${
            disabled
              ? "cursor-not-allowed border-white/[0.06] bg-[#181818]/60 text-[#555555]"
              : isDraggingOver
                ? "border-white/[0.42] bg-[#303030] text-[#f5f5f5]"
                : "border-white/[0.14] bg-[#181818] text-[#c8c8c8] hover:border-white/[0.28] hover:bg-[#242424] hover:text-[#f5f5f5] active:scale-[0.99]"
          }`}
        >
          <Upload
            className="h-3.5 w-3.5 text-[#8a8a8a]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="text-[11px] font-medium">
            {isDraggingOver ? "Drop reference photo" : "Select reference"}
          </span>
          <span className="text-[9.5px] text-[#6e6e6e]">
            Drop photo, click to browse, or press Ctrl+V
          </span>
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          {/* Loaded preview row */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={disabled}
              onClick={openPicker}
              title="Replace reference photo"
              className={`group relative h-[36px] w-[48px] shrink-0 overflow-hidden rounded-[6px] border border-white/[0.12] bg-[#141414] ${
                disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
              }`}
            >
              {referenceThumbUrl ? (
                <img
                  src={referenceThumbUrl}
                  alt={reference.label}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center text-[#666666]">
                  <ImageIcon className="h-4 w-4" strokeWidth={1.6} />
                </span>
              )}
              {!disabled && (
                <span
                  className="absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition-opacity group-hover:opacity-100"
                  aria-hidden="true"
                >
                  <Upload className="h-3 w-3 text-[#f5f5f5]" strokeWidth={2} />
                </span>
              )}
            </button>

            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span
                className="truncate text-[11px] font-medium text-[#e5e5e5]"
                title={reference.label}
              >
                {reference.label}
              </span>
              <div className="flex items-center gap-1">
                {previewSwatches.map((sw) => {
                  const hex = rgbToHex(sw.rgb);
                  const pct = Math.round(sw.areaFraction * 100);
                  return (
                    <span
                      key={sw.id}
                      title={`${sw.label ?? hex} · ${hex} · ${pct}%`}
                      className="h-3 w-3 shrink-0 rounded-full border border-white/[0.18]"
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
                {previewSwatches.length === 0 && (
                  <span className="text-[9.5px] text-[#737373]">
                    No dominant swatches
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Peek Ref control */}
          {(onPeekRefStart || onPeekRefEnd) && (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={!canPeek}
                aria-pressed={isPeeking}
                onPointerDown={handlePeekPointerDown}
                onPointerUp={handlePeekPointerEnd}
                onPointerCancel={handlePeekPointerEnd}
                onLostPointerCapture={handlePeekPointerEnd}
                onPointerLeave={handlePeekPointerEnd}
                onKeyDown={(e) => {
                  if (!canPeek || e.repeat) return;
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    peekingRef.current = true;
                    setIsPeeking(true);
                    onPeekRefStart?.();
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    endPeek();
                  }
                }}
                onBlur={endPeek}
                title="Hold to view reference photo (or hold R)"
                className={`inline-flex h-6 items-center gap-1.5 rounded-[6px] border px-2 text-[10px] font-medium select-none transition-colors duration-150 ${
                  !canPeek
                    ? "cursor-not-allowed border-white/[0.06] bg-[#1a1a1a] text-[#5c5c5c]"
                    : isPeeking
                      ? "border-white/[0.34] bg-[#e5e5e5] text-[#141414]"
                      : "border-white/[0.1] bg-[#242424] text-[#d4d4d4] hover:border-white/[0.2] hover:text-[#f5f5f5]"
                }`}
                style={{ touchAction: "none" }}
              >
                <Eye className="h-3 w-3 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <span>{isPeeking ? "Peeking Ref" : "Peek Ref"}</span>
              </button>

              <span className="text-[9.5px] text-[#737373]">
                Hold{" "}
                <kbd className="rounded-[3px] border border-white/[0.12] bg-[#181818] px-1 py-[0.5px] font-mono text-[8.5px] text-[#b5b5b5]">
                  R
                </kbd>{" "}
                to peek
              </span>
            </div>
          )}

        </div>
      )}

      {/* Zone Tint Delta (Shadows / Midtones / Highlights) — shown for both loaded ref and active SavedLook toneTargets */}
      {hasZoneGaps && zoneTintGaps && (
        <div
          className={`flex flex-col gap-1 border-t border-white/[0.07] pt-2 transition-opacity duration-150 ${
            !reference || isActive ? "opacity-100" : "opacity-55"
          }`}
        >
          <span className="text-[9.5px] font-medium uppercase tracking-[0.06em] text-[#808080]">
            Zone Tint Delta
          </span>

          <div className="flex flex-col gap-1">
            {zoneTintGaps.map((gap) => {
              const srcHex = gap.sourceSample
                ? rgbToHex(gap.sourceSample.rgb)
                : null;
              const refHex = gap.referenceSample
                ? rgbToHex(gap.referenceSample.rgb)
                : null;
              const srcTitle = gap.sourceSample
                ? `Photo ${gap.label}: ${gap.sourceSample.castDetail}`
                : `Photo ${gap.label}: no sample`;
              const refTitle = gap.referenceSample
                ? `Ref ${gap.label}: ${gap.referenceSample.castDetail}`
                : `Ref ${gap.label}: no sample`;

              return (
                <div
                  key={gap.zone}
                  className={`flex items-center gap-1.5 rounded-[6px] border px-2 py-1 text-[10px] transition-colors ${
                    gap.hasGap
                      ? "border-white/[0.12] bg-white/[0.045] text-[#e5e5e5]"
                      : "border-transparent bg-transparent text-[#858585]"
                  }`}
                >
                  <span
                    className={`w-[54px] shrink-0 text-[9.5px] font-medium ${
                      gap.hasGap ? "text-[#e5e5e5]" : "text-[#9a9a9a]"
                    }`}
                  >
                    {gap.label}
                  </span>

                  <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
                    <span
                      title={srcTitle}
                      className={`h-2.5 w-2.5 rounded-full border ${
                        srcHex
                          ? "border-white/[0.2]"
                          : "border-dashed border-white/[0.22] bg-transparent"
                      }`}
                      style={srcHex ? { backgroundColor: srcHex } : undefined}
                    />
                    <span
                      className={`text-[9px] leading-none ${
                        gap.hasGap ? "text-[#b5b5b5]" : "text-[#636363]"
                      }`}
                    >
                      →
                    </span>
                    <span
                      title={refTitle}
                      className={`h-2.5 w-2.5 rounded-full border ${
                        refHex
                          ? gap.hasGap
                            ? "border-[#e5e5e5]/75"
                            : "border-white/[0.2]"
                          : "border-dashed border-white/[0.22] bg-transparent"
                      }`}
                      style={refHex ? { backgroundColor: refHex } : undefined}
                    />
                  </div>

                  <span
                    className={`min-w-0 flex-1 truncate text-[9.5px] leading-tight ${
                      gap.hasGap ? "text-[#e5e5e5]" : "text-[#7d7d7d]"
                    }`}
                    title={gap.directionNote}
                  >
                    {gap.directionNote}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Missing Reference Hues */}
      {reference && hasMissingRefHues && missingRefHues && (
        <div
          className={`flex flex-wrap items-center gap-1 border-t border-white/[0.07] pt-2 transition-opacity duration-150 ${
            isActive ? "opacity-100" : "opacity-55"
          }`}
        >
          {missingRefHues.map((m) => (
            <span
              key={m.index}
              title={`Missing in photo: ${m.hueName} (${m.hex})`}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-white/[0.11] bg-[#242424] px-2 py-[2.5px] text-[9.5px] leading-tight text-[#d4d4d4]"
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full border border-white/[0.24]"
                style={{ backgroundColor: m.hex }}
                aria-hidden="true"
              />
              <span className="truncate">
                Ref has {m.hueName} (not in photo)
              </span>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
