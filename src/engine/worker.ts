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

const workerScope =
  typeof self !== "undefined" ? (self as unknown as WorkerScopeLike) : null;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function getSafeRequestId(req: unknown): number {
  if (req && typeof req === "object") {
    const rawId = (req as { requestId?: unknown }).requestId;
    if (typeof rawId === "number" && Number.isFinite(rawId)) {
      return rawId;
    }
  }
  return -1;
}

/**
 * Dispatch a worker request payload and always emit a matching result or error
 * response (including for unknown/malformed requests) so callers never hang.
 */
export function handleEngineWorkerRequest(
  req: unknown,
  postMessage: (message: EngineWorkerResponse) => void
): void {
  try {
    if (!req || typeof req !== "object") {
      postMessage({
        type: "error",
        requestId: -1,
        message: "Malformed worker request payload.",
      });
      return;
    }

    const typed = req as EngineWorkerRequest;
    if (typed.type === "analyze") {
      const t0 = nowMs();
      const extraction = extractSwatches(
        typed.rgba,
        typed.width,
        typed.height,
        typed.config
      );
      const harmonies = resolveHarmonies(extraction.swatches, typed.guardrails);
      postMessage({
        type: "analyze_result",
        requestId: typed.requestId,
        result: {
          swatches: extraction.swatches,
          chromaticPixelRatio: extraction.chromaticPixelRatio,
          tooLittleColor: extraction.tooLittleColor,
          durationMs: nowMs() - t0,
          harmonies,
          toneSamples: extraction.toneSamples,
        },
      });
      return;
    }

    if (typed.type === "resolve") {
      const t0 = nowMs();
      const harmonies = resolveHarmonies(
        typed.swatches,
        typed.guardrails,
        typed.options
      );
      postMessage({
        type: "resolve_result",
        requestId: typed.requestId,
        harmonies,
        durationMs: nowMs() - t0,
      });
      return;
    }

    const unknownType = String((req as { type?: unknown }).type);
    postMessage({
      type: "error",
      requestId: getSafeRequestId(req),
      message: `Unknown worker request type: ${unknownType}`,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    postMessage({
      type: "error",
      requestId: getSafeRequestId(req),
      message,
    });
  }
}

if (workerScope) {
  workerScope.onmessage = (event: MessageEvent<EngineWorkerRequest>) => {
    handleEngineWorkerRequest(event.data, (msg) => workerScope.postMessage(msg));
  };
}
