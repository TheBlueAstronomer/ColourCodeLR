import { useCallback, useEffect, useState } from "react";
import type {
  BatchManifest,
  BatchManifestItem,
  ExistingGradeState,
  SessionArgs,
} from "../types/contract";

interface UseTauriSessionResult {
  session: SessionArgs;
  isTauri: boolean;
  isReady: boolean;
  inputImageUrl: string | null;
  batchItems: BatchManifestItem[];
  batchAssetUrls: Record<string, string>;
  existingState: ExistingGradeState | null;
  sessionError: string | null;
  finishSession: (payloadJson: string) => Promise<void>;
  cancelSession: () => Promise<void>;
}

const STANDALONE_SESSION: SessionArgs = {
  mode: "standalone",
  inputPath: null,
  outputPath: null,
};

function detectTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function useTauriSession(): UseTauriSessionResult {
  const [isTauri] = useState<boolean>(() => detectTauriRuntime());
  const [session, setSession] = useState<SessionArgs>(STANDALONE_SESSION);
  const [inputImageUrl, setInputImageUrl] = useState<string | null>(null);
  const [batchItems, setBatchItems] = useState<BatchManifestItem[]>([]);
  const [batchAssetUrls, setBatchAssetUrls] = useState<Record<string, string>>({});
  const [existingState, setExistingState] = useState<ExistingGradeState | null>(null);
  const [isReady, setIsReady] = useState<boolean>(() => !detectTauriRuntime());
  const [sessionError, setSessionError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri) {
      return;
    }

    let cancelled = false;

    async function loadArgs() {
      try {
        const { invoke, convertFileSrc } = await import("@tauri-apps/api/core");
        const args = await invoke<SessionArgs>("get_session_args");
        if (cancelled) return;

        setSession(args);
        let existingStateWarning: string | null = null;
        if (args.mode === "lightroom" && args.inputPath) {
          setInputImageUrl(convertFileSrc(args.inputPath));
          setBatchItems([]);
          setBatchAssetUrls({});
          if (args.existingStatePath) {
            try {
              const ex = await invoke<ExistingGradeState | null>("read_existing_state");
              if (!cancelled) setExistingState(ex ?? null);
            } catch (err) {
              console.warn("Failed to read existing Lightroom state:", err);
              if (!cancelled) {
                setExistingState(null);
                existingStateWarning =
                  "Could not read existing Lightroom grade state; defaults will be used.";
              }
            }
          } else {
            setExistingState(null);
          }
        } else if (args.mode === "batch") {
          const manifest = await invoke<BatchManifest>("read_batch_manifest");
          if (cancelled) return;
          const items = Array.isArray(manifest?.items) ? manifest.items : [];
          const urls: Record<string, string> = {};
          for (const item of items) {
            urls[item.id] = convertFileSrc(item.path);
          }
          setInputImageUrl(null);
          setBatchItems(items);
          setBatchAssetUrls(urls);
          setExistingState(null);
        } else {
          setInputImageUrl(null);
          setBatchItems([]);
          setBatchAssetUrls({});
          setExistingState(null);
        }
        setSessionError(existingStateWarning);
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error ? err.message : "Cannot start Tauri session.";
        setSessionError(message);
        setSession(STANDALONE_SESSION);
        setInputImageUrl(null);
        setBatchItems([]);
        setBatchAssetUrls({});
      } finally {
        if (!cancelled) {
          setIsReady(true);
        }
      }
    }

    void loadArgs();

    return () => {
      cancelled = true;
    };
  }, [isTauri]);

  const finishSession = useCallback(
    async (payloadJson: string): Promise<void> => {
      if (!isTauri) {
        return;
      }
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("finish_session", { payload: payloadJson });
    },
    [isTauri]
  );

  const cancelSession = useCallback(async (): Promise<void> => {
    if (!isTauri) {
      return;
    }
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("cancel_session");
  }, [isTauri]);

  return {
    session,
    isTauri,
    isReady,
    inputImageUrl,
    batchItems,
    batchAssetUrls,
    existingState,
    sessionError,
    finishSession,
    cancelSession,
  };
}
