import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Bookmark,
  ChevronDown,
  Download,
  Upload,
  X,
} from "lucide-react";
import { hslToRgb, rgbToHex } from "../engine/colorSpace";
import { rybHueToHex } from "../engine/rybWheel";
import type { SavedLook } from "../types/contract";

export interface LooksPopoverProps {
  looks: SavedLook[];
  activeLookId: string | null;
  canSave: boolean;
  onSaveLook: (name: string) => void;
  onApplyLook: (look: SavedLook) => void;
  onDeleteLook: (id: string) => void;
  onExportLooks: () => void;
  onImportLookFile: (file: File) => void;
}

function getAnchorDots(look: SavedLook): string[] {
  if (look.wheelMode === "rgb" && look.lockedAnchorsStd && look.lockedAnchorsStd.length > 0) {
    return look.lockedAnchorsStd
      .slice(0, 5)
      .map((hue) => rgbToHex(hslToRgb(hue, 0.72, 0.54)));
  }
  if (look.lockedAnchorsRyb && look.lockedAnchorsRyb.length > 0) {
    return look.lockedAnchorsRyb
      .slice(0, 5)
      .map((hue) => rybHueToHex(hue, 0.72, 0.54));
  }
  if (look.lockedAnchorsStd && look.lockedAnchorsStd.length > 0) {
    return look.lockedAnchorsStd
      .slice(0, 5)
      .map((hue) => rgbToHex(hslToRgb(hue, 0.72, 0.54)));
  }
  return [];
}

export function LooksPopover({
  looks,
  activeLookId,
  canSave,
  onSaveLook,
  onApplyLook,
  onDeleteLook,
  onExportLooks,
  onImportLookFile,
}: LooksPopoverProps) {
  const reducedMotion = useReducedMotion();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [open, setOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const trimmedName = nameDraft.trim();
  const canSubmit = canSave && trimmedName.length > 0;

  const handleSave = () => {
    if (!canSubmit) return;
    onSaveLook(trimmedName);
    setNameDraft("");
    inputRef.current?.focus();
  };

  const handleImportChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.currentTarget.value = "";
    if (file) {
      onImportLookFile(file);
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex shrink-0">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportChange}
      />

      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] border px-2 text-[11px] font-medium transition-colors duration-150 active:scale-[0.97] ${
          open
            ? "border-white/[0.24] bg-[#2f2f2f] text-[#f5f5f5]"
            : "border-white/[0.1] bg-[#202020] text-[#d4d4d4] hover:border-white/[0.18] hover:bg-[#272727] hover:text-[#f0f0f0]"
        }`}
      >
        <Bookmark
          className="h-3 w-3 shrink-0 text-[#a3a3a3]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span>Looks</span>
        {looks.length > 0 && (
          <span className="rounded-[4px] bg-white/[0.08] px-1 py-[0.5px] font-mono text-[9px] leading-none text-[#a3a3a3] tabular-nums-data">
            {looks.length}
          </span>
        )}
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-[#8a8a8a] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Saved Looks"
            initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            transition={
              reducedMotion
                ? { duration: 0.08 }
                : { duration: 0.16, ease: [0.22, 1, 0.36, 1] }
            }
            style={{ transformOrigin: "top right" }}
            className="absolute right-0 top-full z-50 mt-1.5 flex w-[292px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[12px] border border-white/[0.12] bg-[#202020] shadow-[0_18px_42px_rgba(0,0,0,0.68)]"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#242424] px-3 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Bookmark
                  className="h-3.5 w-3.5 shrink-0 text-[#c8c8c8]"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                <span className="truncate text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#e5e5e5]">
                  Saved Looks
                </span>
                <span className="rounded-[4px] bg-white/[0.07] px-1 py-[1px] font-mono text-[9px] text-[#9a9a9a] tabular-nums-data">
                  {looks.length}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close looks"
                className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[#8a8a8a] transition-colors hover:bg-white/[0.07] hover:text-[#e5e5e5]"
              >
                <X className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>

            {/* Inline save input row */}
            <div className="flex items-center gap-1.5 border-b border-white/[0.07] bg-[#1e1e1e] px-2.5 py-2">
              <input
                ref={inputRef}
                type="text"
                value={nameDraft}
                disabled={!canSave}
                maxLength={48}
                placeholder={canSave ? "Look name..." : "Open a photo to save"}
                onChange={(e) => setNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSave();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(false);
                  } else {
                    // Prevent single-key shortcuts (e.g. R peek) while typing
                    e.stopPropagation();
                  }
                }}
                className="h-7 min-w-0 flex-1 rounded-[6px] border border-white/[0.1] bg-[#161616] px-2 text-[11px] text-[#e5e5e5] placeholder-[#686868] outline-none transition-colors focus:border-white/[0.24] disabled:cursor-not-allowed disabled:opacity-50"
              />
              <button
                type="button"
                disabled={!canSubmit}
                onClick={handleSave}
                className="inline-flex h-7 shrink-0 items-center justify-center rounded-[6px] border border-white/[0.14] bg-[#2c2c2c] px-2.5 text-[10.5px] font-medium text-[#e5e5e5] transition-colors hover:bg-[#383838] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Save
              </button>
            </div>

            {/* Looks list */}
            <div className="flex max-h-[248px] flex-col gap-1 overflow-y-auto px-2.5 py-2">
              {looks.length === 0 ? (
                <div className="rounded-[8px] border border-dashed border-white/[0.08] bg-[#1a1a1a] px-3 py-4 text-center">
                  <p className="text-[10.5px] leading-snug text-[#787878]">
                    No saved looks. Save the active harmony or reference palette to use it again.
                  </p>
                </div>
              ) : (
                looks.map((look) => {
                  const isActive = look.id === activeLookId;
                  const dots = getAnchorDots(look);
                  const modeLabel = look.mode === "reference" ? "Ref" : "Harmony";

                  return (
                    <div
                      key={look.id}
                      className={`group flex items-center gap-1.5 rounded-[8px] border px-2 py-1.5 transition-colors ${
                        isActive
                          ? "border-white/[0.22] bg-[#2d2d2d]"
                          : "border-white/[0.06] bg-[#1a1a1a] hover:border-white/[0.13] hover:bg-[#252525]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onApplyLook(look);
                          setOpen(false);
                        }}
                        className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                      >
                        <span
                          className={`truncate text-[11px] font-medium leading-tight ${
                            isActive ? "text-[#f5f5f5]" : "text-[#e0e0e0]"
                          }`}
                          title={look.name}
                        >
                          {look.name}
                        </span>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-[4px] border border-white/[0.1] bg-[#282828] px-1.5 py-[1px] text-[8.5px] font-medium uppercase tracking-[0.04em] text-[#c8c8c8]">
                            {modeLabel}
                          </span>
                          <span className="rounded-[4px] border border-white/[0.08] bg-[#222222] px-1.5 py-[1px] font-mono text-[8.5px] uppercase text-[#9a9a9a]">
                            {look.wheelMode}
                          </span>
                          {dots.length > 0 && (
                            <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
                              {dots.map((hex, i) => (
                                <span
                                  key={i}
                                  className="h-2 w-2 rounded-full border border-white/[0.2]"
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </span>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteLook(look.id);
                        }}
                        title={`Delete ${look.name}`}
                        aria-label={`Delete ${look.name}`}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[#7a7a7a] transition-colors hover:bg-white/[0.08] hover:text-[#f0f0f0] active:scale-95"
                      >
                        <X className="h-3 w-3" strokeWidth={2} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer: Import / Export */}
            <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] bg-[#242424] px-2.5 py-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-white/[0.1] bg-[#282828] px-2 text-[10.5px] font-medium text-[#d4d4d4] transition-colors hover:border-white/[0.18] hover:bg-[#323232] hover:text-[#f0f0f0] active:scale-[0.98]"
              >
                <Upload className="h-3 w-3 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <span>Import</span>
              </button>

              <button
                type="button"
                disabled={looks.length === 0}
                onClick={onExportLooks}
                className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-white/[0.1] bg-[#282828] px-2 text-[10.5px] font-medium text-[#d4d4d4] transition-colors hover:border-white/[0.18] hover:bg-[#323232] hover:text-[#f0f0f0] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-3 w-3 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <span>Export</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
