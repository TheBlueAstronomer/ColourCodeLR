/**
 * Pure TypeScript Saved Look persistence, JSON validation/exchange, and anchor solver.
 * Safe in Worker/Node environments (guards `localStorage` access).
 */

import {
  DEFAULT_GUARDRAIL_CONFIG,
  type ExtractedSwatch,
  type GuardrailConfig,
  type HarmonyType,
  type PlannerMode,
  type SavedLook,
  type SwatchShift,
  type ToneSample,
  type WheelMode,
} from "../types/contract";
import { normalizeHue, shortestAngularDelta } from "./colorSpace";
import { applyGuardrailsToShift, applySkinShield } from "./guardrails";
import { fromRybHue, toRybHue } from "./rybWheel";

export const STORAGE_KEY = "colorcode.savedLooks.v1";

const VALID_MODES = new Set<PlannerMode>(["harmony", "reference"]);
const VALID_WHEEL_MODES = new Set<WheelMode>(["ryb", "rgb"]);
const VALID_HARMONY_TYPES = new Set<HarmonyType>([
  "monochromatic",
  "complementary",
  "split_complementary",
  "analogous",
  "triadic",
  "square",
]);
const VALID_TONE_IDS = new Set<ToneSample["id"]>(["shadow", "midtone", "highlight"]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function isFiniteNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((n) => typeof n === "number" && Number.isFinite(n));
}

function isToneSample(value: unknown): value is ToneSample {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    VALID_TONE_IDS.has(obj.id as ToneSample["id"]) &&
    typeof obj.label === "string" &&
    Array.isArray(obj.rgb) &&
    obj.rgb.length === 3 &&
    obj.rgb.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    Array.isArray(obj.oklch) &&
    obj.oklch.length === 3 &&
    obj.oklch.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    typeof obj.stdHue === "number" &&
    Number.isFinite(obj.stdHue) &&
    typeof obj.rybHue === "number" &&
    Number.isFinite(obj.rybHue) &&
    typeof obj.hueName === "string" &&
    typeof obj.castDetail === "string" &&
    typeof obj.isNeutral === "boolean" &&
    typeof obj.pixelCount === "number" &&
    Number.isFinite(obj.pixelCount)
  );
}

/**
 * Validate and sanitize an untrusted JSON value into a `SavedLook`, or return `null`.
 */
export function validateSavedLook(raw: unknown): SavedLook | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.trim().length === 0) return null;
  if (typeof obj.name !== "string" || obj.name.trim().length === 0) return null;
  if (typeof obj.createdAt !== "number" || !Number.isFinite(obj.createdAt)) return null;
  if (typeof obj.mode !== "string" || !VALID_MODES.has(obj.mode as PlannerMode)) return null;
  if (
    typeof obj.wheelMode !== "string" ||
    !VALID_WHEEL_MODES.has(obj.wheelMode as WheelMode)
  ) {
    return null;
  }
  if (
    typeof obj.harmonyType !== "string" ||
    !VALID_HARMONY_TYPES.has(obj.harmonyType as HarmonyType)
  ) {
    return null;
  }
  if (
    obj.rotationOverrideDeg !== null &&
    (typeof obj.rotationOverrideDeg !== "number" || !Number.isFinite(obj.rotationOverrideDeg))
  ) {
    return null;
  }
  if (typeof obj.strength !== "number" || !Number.isFinite(obj.strength)) return null;
  if (typeof obj.skinToneProtection !== "boolean") return null;

  const look: SavedLook = {
    id: obj.id.trim(),
    name: obj.name.trim(),
    createdAt: obj.createdAt,
    mode: obj.mode as PlannerMode,
    wheelMode: obj.wheelMode as WheelMode,
    harmonyType: obj.harmonyType as HarmonyType,
    rotationOverrideDeg:
      obj.rotationOverrideDeg === null ? null : normalizeHue(obj.rotationOverrideDeg),
    strength: clamp(obj.strength, 0, 1),
    skinToneProtection: obj.skinToneProtection,
  };

  if (obj.lockedAnchorsRyb !== undefined) {
    if (!isFiniteNumberArray(obj.lockedAnchorsRyb)) return null;
    look.lockedAnchorsRyb = obj.lockedAnchorsRyb.map((h) => normalizeHue(h));
  }

  if (obj.lockedAnchorsStd !== undefined) {
    if (!isFiniteNumberArray(obj.lockedAnchorsStd)) return null;
    look.lockedAnchorsStd = obj.lockedAnchorsStd.map((h) => normalizeHue(h));
  }

  if (obj.toneTargets !== undefined) {
    if (!Array.isArray(obj.toneTargets) || !obj.toneTargets.every(isToneSample)) {
      return null;
    }
    look.toneTargets = obj.toneTargets.map((t) => ({
      ...t,
      rgb: [...t.rgb] as [number, number, number],
      oklch: [...t.oklch] as [number, number, number],
    }));
  }

  if (obj.referenceLabel !== undefined) {
    if (typeof obj.referenceLabel !== "string") return null;
    look.referenceLabel = obj.referenceLabel;
  }

  return look;
}

/**
 * Load all valid saved looks from `localStorage`. Returns `[]` safely when unavailable.
 */
export function loadSavedLooks(): SavedLook[] {
  if (typeof localStorage === "undefined") {
    return [];
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: SavedLook[] = [];
    for (const entry of parsed) {
      const look = validateSavedLook(entry);
      if (look) valid.push(look);
    }
    return valid;
  } catch {
    return [];
  }
}

/**
 * Persist saved looks to `localStorage` safely (no-op when unavailable).
 */
export function saveSavedLooks(looks: SavedLook[]): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(looks));
  } catch {
    // Ignore storage quota or restricted-environment errors
  }
}

/**
 * Serialize a `SavedLook` to formatted JSON for sharing or backup.
 */
export function exportLookJson(look: SavedLook): string {
  return JSON.stringify(look, null, 2);
}

/**
 * Parse and validate a `SavedLook` JSON payload. Supports either a single look
 * object or a `{ looks: SavedLook[] }` wrapper (returning the first valid look).
 */
export function parseLookJson(json: string): SavedLook | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Array.isArray((parsed as { looks?: unknown }).looks)
    ) {
      const looks = (parsed as { looks: unknown[] }).looks;
      for (const entry of looks) {
        const valid = validateSavedLook(entry);
        if (valid) return valid;
      }
      return null;
    }
    return validateSavedLook(parsed);
  } catch {
    return null;
  }
}

export interface CreateSavedLookInput {
  id?: string;
  name: string;
  createdAt?: number;
  mode: PlannerMode;
  wheelMode: WheelMode;
  harmonyType: HarmonyType;
  rotationOverrideDeg: number | null;
  strength: number;
  skinToneProtection: boolean;
  lockedAnchorsRyb?: number[];
  lockedAnchorsStd?: number[];
  toneTargets?: ToneSample[];
  referenceLabel?: string;
}

/**
 * Build a sanitized `SavedLook` snapshot from the current planner state.
 */
export function createSavedLookFromState(input: CreateSavedLookInput): SavedLook {
  const id =
    input.id?.trim() ||
    `look-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const look: SavedLook = {
    id,
    name: input.name.trim() || "Untitled Look",
    createdAt:
      typeof input.createdAt === "number" && Number.isFinite(input.createdAt)
        ? input.createdAt
        : Date.now(),
    mode: input.mode,
    wheelMode: input.wheelMode,
    harmonyType: input.harmonyType,
    rotationOverrideDeg:
      input.rotationOverrideDeg === null
        ? null
        : normalizeHue(input.rotationOverrideDeg),
    strength: clamp(input.strength, 0, 1),
    skinToneProtection: input.skinToneProtection,
  };

  if (input.lockedAnchorsRyb) {
    look.lockedAnchorsRyb = input.lockedAnchorsRyb.map((h) => normalizeHue(h));
  }
  if (input.lockedAnchorsStd) {
    look.lockedAnchorsStd = input.lockedAnchorsStd.map((h) => normalizeHue(h));
  }
  if (input.toneTargets) {
    look.toneTargets = input.toneTargets.map((t) => ({
      ...t,
      rgb: [...t.rgb] as [number, number, number],
      oklch: [...t.oklch] as [number, number, number],
    }));
  }
  if (input.referenceLabel !== undefined) {
    look.referenceLabel = input.referenceLabel;
  }

  return look;
}

/**
 * Solve source swatches onto arbitrary locked hue anchors in the active wheel space.
 * Returned `deltaHueDeg` values are post-guardrail and pre-strength, matching the rest
 * of the engine contract.
 */
export function matchSwatchesToAnchors(
  swatches: ExtractedSwatch[],
  anchorRybHues: number[],
  anchorStdHues: number[],
  wheelMode: WheelMode = "ryb",
  guardrails?: Partial<GuardrailConfig>,
  _strength = 1
): { shifts: SwatchShift[]; matchPct: number } {
  const cfg: GuardrailConfig = {
    ...DEFAULT_GUARDRAIL_CONFIG,
    ...guardrails,
  };

  const count = Math.max(anchorRybHues.length, anchorStdHues.length);
  if (count === 0) {
    return {
      shifts: swatches.map((sw) => ({
        swatchId: sw.id,
        targetRybHue: sw.rybHue,
        targetStdHue: sw.stdHue,
        deltaHueDeg: 0,
        deltaSat: 0,
        deltaLum: 0,
      })),
      matchPct: 100,
    };
  }

  const stdAnchors: number[] = [];
  const rybAnchors: number[] = [];
  for (let i = 0; i < count; i++) {
    const hasStd = i < anchorStdHues.length && Number.isFinite(anchorStdHues[i]);
    const hasRyb = i < anchorRybHues.length && Number.isFinite(anchorRybHues[i]);
    if (hasStd && hasRyb) {
      stdAnchors.push(normalizeHue(anchorStdHues[i]));
      rybAnchors.push(normalizeHue(anchorRybHues[i]));
    } else if (hasStd) {
      const std = normalizeHue(anchorStdHues[i]);
      stdAnchors.push(std);
      rybAnchors.push(toRybHue(std));
    } else if (hasRyb) {
      const ryb = normalizeHue(anchorRybHues[i]);
      rybAnchors.push(ryb);
      stdAnchors.push(fromRybHue(ryb));
    }
  }

  if (stdAnchors.length === 0) {
    return {
      shifts: swatches.map((sw) => ({
        swatchId: sw.id,
        targetRybHue: sw.rybHue,
        targetStdHue: sw.stdHue,
        deltaHueDeg: 0,
        deltaSat: 0,
        deltaLum: 0,
      })),
      matchPct: 100,
    };
  }

  const isRgb = wheelMode === "rgb";
  const activeAnchors = isRgb ? stdAnchors : rybAnchors;

  let weightedDeltaSum = 0;
  let totalWeight = 0;

  const shifts: SwatchShift[] = swatches.map((sw) => {
    if (sw.muted || sw.pinned) {
      return {
        swatchId: sw.id,
        targetRybHue: sw.rybHue,
        targetStdHue: sw.stdHue,
        deltaHueDeg: 0,
        deltaSat: 0,
        deltaLum: 0,
      };
    }

    const swHue = isRgb ? sw.stdHue : sw.rybHue;
    let bestIdx = 0;
    let bestAbsWheelDelta = Infinity;
    for (let i = 0; i < activeAnchors.length; i++) {
      const absDelta = Math.abs(shortestAngularDelta(swHue, activeAnchors[i]));
      if (absDelta < bestAbsWheelDelta) {
        bestAbsWheelDelta = absDelta;
        bestIdx = i;
      }
    }

    weightedDeltaSum += sw.weight * bestAbsWheelDelta;
    totalWeight += sw.weight;

    const rawDeltaStdDeg = shortestAngularDelta(sw.stdHue, stdAnchors[bestIdx]);
    const deltaHueDeg = applyGuardrailsToShift(sw, rawDeltaStdDeg, cfg);
    const targetStdHue = normalizeHue(sw.stdHue + deltaHueDeg);
    const targetRybHue =
      deltaHueDeg === rawDeltaStdDeg ? rybAnchors[bestIdx] : toRybHue(targetStdHue);

    return {
      swatchId: sw.id,
      targetRybHue,
      targetStdHue,
      deltaHueDeg,
      deltaSat: 0,
      deltaLum: 0,
      targetAnchorIndex: bestIdx,
    };
  });

  const shieldedShifts = applySkinShield(swatches, shifts, cfg);
  const avgScore = totalWeight > 0 ? weightedDeltaSum / totalWeight : 0;
  const matchPct = Math.round(clamp(100 - avgScore * 1.4, 0, 100));

  return { shifts: shieldedShifts, matchPct };
}
