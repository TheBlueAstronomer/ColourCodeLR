import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EngineWorkerRequest,
  EngineWorkerResponse,
  ExtractedSwatch,
  ExtractionConfig,
  ExtractionResult,
  GuardrailConfig,
  HarmonySolveOptions,
  HarmonySuggestion,
  ToneSample,
} from "../types/contract";

export interface ImageBufferData {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Downscales an image source to fit within `maxEdge` on an offscreen canvas
 * and returns raw RGBA pixels for fast Web Worker clustering.
 */
export function extractImageDataForAnalysis(
  img: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  maxEdge = 256
): ImageBufferData {
  const natW = img instanceof HTMLImageElement ? img.naturalWidth || img.width : img.width;
  const natH = img instanceof HTMLImageElement ? img.naturalHeight || img.height : img.height;

  if (natW <= 0 || natH <= 0) {
    throw new Error("Photo size is zero.");
  }

  const scale = Math.min(1, maxEdge / Math.max(natW, natH));
  const width = Math.max(1, Math.round(natW * scale));
  const height = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Cannot create 2D canvas for photo analysis.");
  }

  ctx.drawImage(img, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);

  return {
    rgba: imageData.data,
    width,
    height,
  };
}

interface UseEngineWorkerResult {
  analyze: (
    buffer: ImageBufferData,
    config?: Partial<ExtractionConfig>,
    guardrails?: Partial<GuardrailConfig>
  ) => void;
  resolve: (
    swatches: ExtractedSwatch[],
    guardrails?: Partial<GuardrailConfig>,
    options?: HarmonySolveOptions
  ) => void;
  isAnalyzing: boolean;
  isResolving: boolean;
  showLabourLabel: boolean;
  error: string | null;
  lastResult: ExtractionResult | null;
  lastHarmonies: HarmonySuggestion[] | null;
  toneSamples: ToneSample[];
  durationMs: number | null;
  clearError: () => void;
}

const LABOUR_ILLUSION_DELAY_MS = 120;

export function useEngineWorker(): UseEngineWorkerResult {
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const labourTimerRef = useRef<number | null>(null);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [showLabourLabel, setShowLabourLabel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ExtractionResult | null>(null);
  const [lastHarmonies, setLastHarmonies] = useState<HarmonySuggestion[] | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);

  const stopLabourTimer = useCallback(() => {
    if (labourTimerRef.current !== null) {
      window.clearTimeout(labourTimerRef.current);
      labourTimerRef.current = null;
    }
    setShowLabourLabel(false);
  }, []);

  const startLabourTimer = useCallback(() => {
    if (labourTimerRef.current !== null) {
      window.clearTimeout(labourTimerRef.current);
    }
    setShowLabourLabel(false);
    labourTimerRef.current = window.setTimeout(() => {
      setShowLabourLabel(true);
    }, LABOUR_ILLUSION_DELAY_MS);
  }, []);

  useEffect(() => {
    const worker = new Worker(new URL("../engine/worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<EngineWorkerResponse>) => {
      const data = event.data;
      // Discard stale responses from superseded pin/mute/k/image requests
      if (data.requestId !== requestIdRef.current) {
        return;
      }

      if (data.type === "analyze_result") {
        stopLabourTimer();
        setIsAnalyzing(false);
        setIsResolving(false);
        setError(null);
        setLastResult(data.result);
        setLastHarmonies(data.result.harmonies);
        setDurationMs(data.result.durationMs);
      } else if (data.type === "resolve_result") {
        stopLabourTimer();
        setIsAnalyzing(false);
        setIsResolving(false);
        setError(null);
        setLastHarmonies(data.harmonies);
        setDurationMs(data.durationMs);
      } else if (data.type === "error") {
        stopLabourTimer();
        setIsAnalyzing(false);
        setIsResolving(false);
        setError(data.message);
      }
    };

    worker.onerror = (err) => {
      stopLabourTimer();
      setIsAnalyzing(false);
      setIsResolving(false);
      setError(err.message || "Color engine worker stopped.");
    };

    return () => {
      stopLabourTimer();
      worker.terminate();
      workerRef.current = null;
    };
  }, [stopLabourTimer]);

  const analyze = useCallback(
    (
      buffer: ImageBufferData,
      config?: Partial<ExtractionConfig>,
      guardrails?: Partial<GuardrailConfig>
    ) => {
      const worker = workerRef.current;
      if (!worker) return;

      const requestId = ++requestIdRef.current;
      setIsAnalyzing(true);
      setIsResolving(false);
      setError(null);
      startLabourTimer();

      // Clone buffer so caller can safely reuse the original ImageBufferData (e.g. changing k)
      const rgbaCopy = new Uint8ClampedArray(buffer.rgba);
      const message: EngineWorkerRequest = {
        type: "analyze",
        requestId,
        rgba: rgbaCopy,
        width: buffer.width,
        height: buffer.height,
        config,
        guardrails,
      };
      worker.postMessage(message, [rgbaCopy.buffer]);
    },
    [startLabourTimer]
  );

  const resolve = useCallback(
    (
      swatches: ExtractedSwatch[],
      guardrails?: Partial<GuardrailConfig>,
      options?: HarmonySolveOptions
    ) => {
      const worker = workerRef.current;
      if (!worker) return;

      const requestId = ++requestIdRef.current;
      stopLabourTimer();
      setIsAnalyzing(false);
      setIsResolving(true);
      setError(null);

      const message: EngineWorkerRequest = {
        type: "resolve",
        requestId,
        swatches,
        guardrails,
        options,
      };
      worker.postMessage(message);
    },
    [stopLabourTimer]
  );

  const clearError = useCallback(() => setError(null), []);

  const toneSamples = lastResult?.toneSamples ?? [];

  return {
    analyze,
    resolve,
    isAnalyzing,
    isResolving,
    showLabourLabel,
    error,
    lastResult,
    lastHarmonies,
    toneSamples,
    durationMs,
    clearError,
  };
}
