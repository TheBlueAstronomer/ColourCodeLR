/**
 * Web Worker entrypoint for off-main-thread OKLab color extraction
 * and RYB harmony resolution.
 */

import type {
  EngineWorkerRequest,
  EngineWorkerResponse,
} from "../types/contract";
import { extractSwatches } from "./extractor";
import { resolveHarmonies } from "./harmonies";

interface WorkerScopeLike {
  postMessage(message: EngineWorkerResponse): void;
  onmessage: ((event: MessageEvent<EngineWorkerRequest>) => void) | null;
}

const workerScope = self as unknown as WorkerScopeLike;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

workerScope.onmessage = (event: MessageEvent<EngineWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === "analyze") {
      const t0 = nowMs();
      const extraction = extractSwatches(
        req.rgba,
        req.width,
        req.height,
        req.config
      );
      const harmonies = resolveHarmonies(extraction.swatches, req.guardrails);
      const response: EngineWorkerResponse = {
        type: "analyze_result",
        requestId: req.requestId,
        result: {
          swatches: extraction.swatches,
          chromaticPixelRatio: extraction.chromaticPixelRatio,
          tooLittleColor: extraction.tooLittleColor,
          durationMs: nowMs() - t0,
          harmonies,
          toneSamples: extraction.toneSamples,
        },
      };
      workerScope.postMessage(response);
      return;
    }

    if (req.type === "resolve") {
      const t0 = nowMs();
      const harmonies = resolveHarmonies(req.swatches, req.guardrails, req.options);
      const response: EngineWorkerResponse = {
        type: "resolve_result",
        requestId: req.requestId,
        harmonies,
        durationMs: nowMs() - t0,
      };
      workerScope.postMessage(response);
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const response: EngineWorkerResponse = {
      type: "error",
      requestId: req?.requestId ?? -1,
      message,
    };
    workerScope.postMessage(response);
  }
};
