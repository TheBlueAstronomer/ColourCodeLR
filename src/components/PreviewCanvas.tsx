import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Info,
  Upload,
  Image as ImageIcon,
  Pipette,
  MapPin,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  describeHueDetail,
  getHueName,
  rgbToHex,
  rgbToHsl,
  rgbToOklch,
} from "../engine/colorSpace";
import type {
  BackdropTone,
  ColorGradingSettings,
  ExtractedSwatch,
} from "../types/contract";
import {
  PreviewRenderer,
  type PreviewSwatchUniform,
} from "../renderer/previewShader";

export type CompareMode = "after" | "before" | "split";

const BACKDROP_TONES: Array<{
  id: BackdropTone;
  label: string;
  color: string;
  swatchBorderClass: string;
}> = [
  {
    id: "dark",
    label: "Dark backdrop (#181818)",
    color: "#181818",
    swatchBorderClass: "border-white/30",
  },
  {
    id: "mid",
    label: "Mid-gray backdrop (#525252)",
    color: "#525252",
    swatchBorderClass: "border-white/25",
  },
  {
    id: "light",
    label: "Light backdrop (#c8c8c8)",
    color: "#c8c8c8",
    swatchBorderClass: "border-black/25",
  },
];

export interface PreviewCanvasProps {
  mode: "lightroom" | "standalone";
  imageSrc: string | null;
  imageElement: HTMLImageElement | HTMLCanvasElement | null;
  swatchUniforms: PreviewSwatchUniform[];
  swatches: ExtractedSwatch[];
  isPeekingOriginal: boolean;
  isPickingColor: boolean;
  pickingTargetLabel?: string | null;
  onTogglePickingColor: () => void;
  onPickColorFromImage: (rgb: [number, number, number], samplePos: [number, number]) => void;
  focusedSwatchId: string | null;
  onFocusSwatch: (id: string | null) => void;
  onImageFileSelected: (file: File) => void;
  onMultipleFilesSelected?: (files: File[]) => void;
  onLoadSampleScene: () => void;
  loadError: string | null;
  maxCustomReached?: boolean;
  backdropTone?: BackdropTone;
  onBackdropToneChange?: (tone: BackdropTone) => void;
  bypassToneGates?: boolean;
  broadMixerMode?: boolean;
  colorGrading?: ColorGradingSettings | null;
  referenceThumbUrl?: string | null;
  isPeekingReference?: boolean;
  onTogglePeekReference?: () => void;
}

function isSupportedImageFile(file: File): boolean {
  return (
    file.type.startsWith("image/") ||
    /\.(jpe?g|png|webp|tiff?|avif|bmp|gif)$/i.test(file.name)
  );
}

/**
 * Generates a rich synthetic photographic sample scene (warm sunset horizon,
 * deep teal/cerulean sky, olive foliage foothills, terracotta foreground rock,
 * and a soft warm portrait-tone highlight sphere) for instant 1-click testing
 * in standalone mode.
 */
export function createSampleSceneCanvas(): HTMLCanvasElement {
  const w = 1280;
  const h = 853;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // Sky gradient: deep cerulean-teal zenith -> dusty slate -> warm apricot horizon
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0.0, "#123447");
  sky.addColorStop(0.35, "#235c73");
  sky.addColorStop(0.68, "#6a8e9c");
  sky.addColorStop(0.88, "#d99f72");
  sky.addColorStop(1.0, "#f0a963");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Subtle solar glow
  const sunX = w * 0.68;
  const sunY = h * 0.5;
  const sunGlow = ctx.createRadialGradient(sunX, sunY, 16, sunX, sunY, 390);
  sunGlow.addColorStop(0.0, "rgba(255, 232, 194, 0.95)");
  sunGlow.addColorStop(0.18, "rgba(244, 168, 92, 0.55)");
  sunGlow.addColorStop(0.55, "rgba(215, 114, 62, 0.16)");
  sunGlow.addColorStop(1.0, "rgba(215, 114, 62, 0)");
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, w, h);

  // Distant blue-slate mountain ridge
  ctx.beginPath();
  ctx.moveTo(0, h * 0.58);
  for (let x = 0; x <= w; x += 24) {
    const t = x / w;
    const ridge =
      Math.sin(t * 7.2 + 0.4) * 34 +
      Math.sin(t * 17.5 + 1.1) * 14 +
      Math.cos(t * 3.1) * 26;
    ctx.lineTo(x, h * 0.56 - ridge);
  }
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fillStyle = "#314957";
  ctx.fill();

  // Midground olive-sage rolling hills
  ctx.beginPath();
  ctx.moveTo(0, h * 0.66);
  for (let x = 0; x <= w; x += 20) {
    const t = x / w;
    const hill = Math.sin(t * 5.3 + 2.0) * 42 + Math.cos(t * 11.4) * 12;
    ctx.lineTo(x, h * 0.66 - hill);
  }
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  const hillGrad = ctx.createLinearGradient(0, h * 0.55, 0, h * 0.85);
  hillGrad.addColorStop(0, "#516146");
  hillGrad.addColorStop(1, "#2f3a2a");
  ctx.fillStyle = hillGrad;
  ctx.fill();

  // Calm water reflection band
  const waterGrad = ctx.createLinearGradient(0, h * 0.69, 0, h * 0.82);
  waterGrad.addColorStop(0, "#295264");
  waterGrad.addColorStop(0.5, "#1f3e4d");
  waterGrad.addColorStop(1, "#182d38");
  ctx.fillStyle = waterGrad;
  ctx.fillRect(0, h * 0.70, w, h * 0.13);

  // Golden sun shimmer across water
  for (let i = 0; i < 38; i++) {
    const y = h * 0.705 + i * 2.8;
    const spread = 50 + i * 5.4;
    const alpha = Math.max(0.05, 0.52 - i * 0.012);
    ctx.fillStyle = `rgba(246, 178, 107, ${alpha.toFixed(3)})`;
    const jitter = Math.sin(i * 4.7) * 18;
    ctx.fillRect(sunX - spread / 2 + jitter, y, spread * (0.7 + (i % 3) * 0.15), 1.6);
  }

  // Foreground warm terracotta bank
  ctx.beginPath();
  ctx.moveTo(0, h * 0.77);
  ctx.bezierCurveTo(w * 0.28, h * 0.79, w * 0.52, h * 0.86, w, h * 0.80);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  const fgGrad = ctx.createLinearGradient(0, h * 0.77, w, h);
  fgGrad.addColorStop(0, "#9c563a");
  fgGrad.addColorStop(0.45, "#78422e");
  fgGrad.addColorStop(1, "#452920");
  ctx.fillStyle = fgGrad;
  ctx.fill();

  // Warm skin-tone reference object (smooth lit sculptural stone/sphere)
  const spX = w * 0.27;
  const spY = h * 0.74;
  const spR = 78;
  const sphere = ctx.createRadialGradient(
    spX + 26,
    spY - 22,
    10,
    spX,
    spY,
    spR
  );
  sphere.addColorStop(0.0, "#f2ccb0");
  sphere.addColorStop(0.45, "#d8a07d");
  sphere.addColorStop(0.82, "#9a644b");
  sphere.addColorStop(1.0, "#5c392b");
  ctx.beginPath();
  ctx.arc(spX, spY, spR, 0, Math.PI * 2);
  ctx.fillStyle = sphere;
  ctx.fill();

  // Soft olive botanical cluster accent on right foreground
  const leaves: Array<[number, number, number, string]> = [
    [w * 0.84, h * 0.81, 56, "#4d6b47"],
    [w * 0.89, h * 0.77, 48, "#617f53"],
    [w * 0.80, h * 0.84, 42, "#3a5236"],
    [w * 0.93, h * 0.83, 62, "#2f442d"],
  ];
  for (const [lx, ly, lr, color] of leaves) {
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  return canvas;
}

export function PreviewCanvas({
  mode,
  imageSrc,
  imageElement,
  swatchUniforms,
  swatches,
  isPeekingOriginal,
  isPickingColor,
  pickingTargetLabel = null,
  onTogglePickingColor,
  onPickColorFromImage,
  focusedSwatchId,
  onFocusSwatch,
  onImageFileSelected,
  onMultipleFilesSelected,
  onLoadSampleScene,
  loadError,
  maxCustomReached = false,
  backdropTone,
  onBackdropToneChange,
  bypassToneGates = false,
  broadMixerMode = false,
  colorGrading = null,
  referenceThumbUrl = null,
  isPeekingReference = false,
  onTogglePeekReference,
}: PreviewCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dropFlashTimerRef = useRef<number | null>(null);

  const [compareMode, setCompareMode] = useState<CompareMode>("after");
  const [internalBackdropTone, setInternalBackdropTone] =
    useState<BackdropTone>("dark");
  const [splitPos, setSplitPos] = useState(0.5);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isWebGLFallback, setIsWebGLFallback] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [justDropped, setJustDropped] = useState(false);
  const [showColorInfo, setShowColorInfo] = useState(false);
  const [showPins, setShowPins] = useState(true);
  const [hoverSample, setHoverSample] = useState<{
    rgb: [number, number, number];
    x: number;
    y: number;
    normX: number;
    normY: number;
  } | null>(null);
  const [canvasCssSize, setCanvasCssSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
    pointerId: number;
  } | null>(null);
  const zoomRef = useRef(1);
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  zoomRef.current = zoom;
  panRef.current = pan;

  const MIN_ZOOM = 1;
  const MAX_ZOOM = 8;

  const clampPan = useCallback(
    (nextZoom: number, x: number, y: number): { x: number; y: number } => {
      if (nextZoom <= 1.001) return { x: 0, y: 0 };
      const maxX = Math.max(0, ((canvasCssSize.w || 600) * (nextZoom - 1)) / 2 + 40);
      const maxY = Math.max(0, ((canvasCssSize.h || 400) * (nextZoom - 1)) / 2 + 40);
      return {
        x: Math.max(-maxX, Math.min(maxX, x)),
        y: Math.max(-maxY, Math.min(maxY, y)),
      };
    },
    [canvasCssSize.w, canvasCssSize.h]
  );

  const applyZoomAtPoint = useCallback(
    (targetZoom: number, clientX?: number, clientY?: number) => {
      const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom));
      if (clampedZoom <= 1.001) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        return;
      }
      const prevZoom = zoomRef.current;
      const prevPan = panRef.current;
      let nextX = prevPan.x;
      let nextY = prevPan.y;
      if (
        clientX !== undefined &&
        clientY !== undefined &&
        containerRef.current
      ) {
        const rect = containerRef.current.getBoundingClientRect();
        const cx = clientX - (rect.left + rect.width / 2);
        const cy = clientY - (rect.top + rect.height / 2);
        const ratio = clampedZoom / Math.max(prevZoom, 1);
        nextX = cx - (cx - prevPan.x) * ratio;
        nextY = cy - (cy - prevPan.y) * ratio;
      } else {
        const ratio = clampedZoom / Math.max(prevZoom, 1);
        nextX = prevPan.x * ratio;
        nextY = prevPan.y * ratio;
      }
      setZoom(clampedZoom);
      setPan(clampPan(clampedZoom, nextX, nextY));
    },
    [clampPan]
  );

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  // Reset zoom/pan cleanly when a different image loads
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [imageElement]);

  // Smooth wheel / trackpad pinch zoom toward cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !imageElement) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0018));
      applyZoomAtPoint(zoomRef.current * factor, e.clientX, e.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [imageElement, applyZoomAtPoint]);

  // Keyboard zoom shortcuts (+ / = zoom in, - zoom out, 0 reset fit)
  useEffect(() => {
    if (!imageElement) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        applyZoomAtPoint(zoomRef.current * 1.25);
      } else if (e.key === "-") {
        e.preventDefault();
        applyZoomAtPoint(zoomRef.current / 1.25);
      } else if (e.key === "0") {
        e.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [imageElement, applyZoomAtPoint, resetZoom]);

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isPickingColor || !imageElement) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button") || target?.getAttribute("role") === "slider") {
      return;
    }
    if (zoomRef.current > 1.05) {
      resetZoom();
    } else {
      applyZoomAtPoint(2, e.clientX, e.clientY);
    }
  };

  const handlePanPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || zoomRef.current <= 1.01 || isPickingColor) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button") || target?.getAttribute("role") === "slider") {
      return;
    }
    e.preventDefault();
    panStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: panRef.current.x,
      panY: panRef.current.y,
      pointerId: e.pointerId,
    };
    setIsPanning(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic capture failures
    }
  };

  const handlePanPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = panStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dx = e.clientX - start.clientX;
    const dy = e.clientY - start.clientY;
    setPan(clampPan(zoomRef.current, start.panX + dx, start.panY + dy));
  };

  const handlePanPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const start = panStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    panStartRef.current = null;
    setIsPanning(false);
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic release failures
    }
  };

  const activeBackdropTone = backdropTone ?? internalBackdropTone;
  const activeBackdropColor =
    BACKDROP_TONES.find((t) => t.id === activeBackdropTone)?.color ?? "#181818";

  const handleBackdropToneChange = (tone: BackdropTone) => {
    if (backdropTone === undefined) {
      setInternalBackdropTone(tone);
    }
    onBackdropToneChange?.(tone);
  };

  const triggerDropFlash = useCallback(() => {
    setJustDropped(true);
    if (dropFlashTimerRef.current !== null) {
      window.clearTimeout(dropFlashTimerRef.current);
    }
    dropFlashTimerRef.current = window.setTimeout(() => {
      setJustDropped(false);
      dropFlashTimerRef.current = null;
    }, 180);
  }, []);

  useEffect(() => {
    return () => {
      if (dropFlashTimerRef.current !== null) {
        window.clearTimeout(dropFlashTimerRef.current);
      }
    };
  }, []);

  // Clipboard image paste (Ctrl+V / Cmd+V) in standalone mode
  useEffect(() => {
    if (mode !== "standalone") return;

    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }

      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            triggerDropFlash();
            onImageFileSelected(file);
            return;
          }
        }
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => {
      window.removeEventListener("paste", handlePaste);
    };
  }, [mode, onImageFileSelected, triggerDropFlash]);

  // Cache an offscreen ungraded 2D pixel buffer of imageElement for instant 0-latency eyedropper sampling
  useEffect(() => {
    if (!imageElement) {
      sampleCanvasRef.current = null;
      setHoverSample(null);
      return;
    }
    const natW =
      imageElement instanceof HTMLImageElement
        ? imageElement.naturalWidth || imageElement.width
        : imageElement.width;
    const natH =
      imageElement instanceof HTMLImageElement
        ? imageElement.naturalHeight || imageElement.height
        : imageElement.height;
    if (natW <= 0 || natH <= 0) return;

    const maxEdge = 1024;
    const scale = Math.min(1, maxEdge / Math.max(natW, natH));
    const sw = Math.max(1, Math.round(natW * scale));
    const sh = Math.max(1, Math.round(natH * scale));
    const off = document.createElement("canvas");
    off.width = sw;
    off.height = sh;
    const ctx = off.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(imageElement, 0, 0, sw, sh);
      sampleCanvasRef.current = off;
    }
  }, [imageElement]);

  const sampleRgbAtNormalized = useCallback(
    (normX: number, normY: number): [number, number, number] | null => {
      const off = sampleCanvasRef.current;
      if (!off) return null;
      const ctx = off.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      const px = Math.min(off.width - 1, Math.max(0, Math.round(normX * (off.width - 1))));
      const py = Math.min(off.height - 1, Math.max(0, Math.round(normY * (off.height - 1))));
      // Average tiny 3x3 patch to resist single-pixel RAW noise
      const x0 = Math.max(0, px - 1);
      const y0 = Math.max(0, py - 1);
      const x1 = Math.min(off.width - 1, px + 1);
      const y1 = Math.min(off.height - 1, py + 1);
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      const data = ctx.getImageData(x0, y0, w, h).data;
      let r = 0,
        g = 0,
        b = 0;
      const count = w * h;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
      }
      return [
        Math.round(r / count),
        Math.round(g / count),
        Math.round(b / count),
      ];
    },
    []
  );

  const handleCanvasPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!isPickingColor || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const rgb = sampleRgbAtNormalized(normX, normY);
    if (rgb) {
      const z = Math.max(zoomRef.current, 1);
      setHoverSample({
        rgb,
        x: (e.clientX - rect.left) / z,
        y: (e.clientY - rect.top) / z,
        normX,
        normY,
      });
    }
  };

  const handleCanvasPointerLeave = () => {
    setHoverSample(null);
  };

  const handleCanvasPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!isPickingColor || e.button !== 0 || !canvasRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const rgb = sampleRgbAtNormalized(normX, normY);
    if (rgb) {
      onPickColorFromImage(rgb, [normX, normY]);
    }
  };

  // Compute aspect-fit dimensions inside the preview container
  const updateCanvasSize = useCallback(() => {
    const container = containerRef.current;
    if (!container || !imageElement) {
      setCanvasCssSize({ w: 0, h: 0 });
      return;
    }

    const rect = container.getBoundingClientRect();
    const padX = 32;
    const padTop = 24;
    const padBottom = 64; // clearance for floating toolbar
    const availW = Math.max(120, rect.width - padX * 2);
    const availH = Math.max(120, rect.height - padTop - padBottom);

    const natW =
      imageElement instanceof HTMLImageElement
        ? imageElement.naturalWidth || imageElement.width
        : imageElement.width;
    const natH =
      imageElement instanceof HTMLImageElement
        ? imageElement.naturalHeight || imageElement.height
        : imageElement.height;

    if (natW <= 0 || natH <= 0) return;

    const scale = Math.min(availW / natW, availH / natH);
    const cssW = Math.max(1, Math.round(natW * scale));
    const cssH = Math.max(1, Math.round(natH * scale));
    setCanvasCssSize({ w: cssW, h: cssH });

    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const activeZoom = Math.max(1, zoomRef.current);
    const maxBackingEdge = rendererRef.current
      ? Math.min(4096, rendererRef.current.getMaxTextureSize())
      : 4096;
    const targetLongEdge = Math.min(
      Math.max(natW, natH),
      maxBackingEdge,
      Math.round(Math.max(cssW, cssH) * dpr * activeZoom)
    );
    const backScale = targetLongEdge / Math.max(natW, natH);
    const pxW = Math.max(1, Math.round(natW * backScale));
    const pxH = Math.max(1, Math.round(natH * backScale));

    if (rendererRef.current) {
      rendererRef.current.resize(pxW, pxH);
    } else {
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      const ctx2d = canvas.getContext("2d");
      if (ctx2d) {
        ctx2d.drawImage(imageElement, 0, 0, pxW, pxH);
      }
    }
  }, [imageElement]);

  // Initialize WebGL2 renderer (with 2D fallback) when canvas mounts for an image
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageElement) {
      return;
    }

    if (!PreviewRenderer.isWebGL2Supported()) {
      setIsWebGLFallback(true);
      updateCanvasSize();
      return;
    }

    let renderer: PreviewRenderer | null = null;
    try {
      renderer = new PreviewRenderer(canvas);
      renderer.uploadImage(imageElement);
      rendererRef.current = renderer;
      setIsWebGLFallback(false);
    } catch {
      setIsWebGLFallback(true);
      rendererRef.current = null;
    }

    updateCanvasSize();

    return () => {
      if (renderer) {
        renderer.dispose();
        if (rendererRef.current === renderer) {
          rendererRef.current = null;
        }
      }
    };
  }, [imageElement, updateCanvasSize]);

  // Re-rasterize backing canvas sharper as user zooms in (capped cleanly at native res / 4096px)
  useEffect(() => {
    if (!imageElement) return;
    const id = window.requestAnimationFrame(() => {
      updateCanvasSize();
      const renderer = rendererRef.current;
      if (renderer) {
        const showOriginal = isPeekingOriginal || compareMode === "before";
        const activeSplitPos =
          !isPeekingOriginal && compareMode === "split" ? splitPos : -1;
        renderer.render({
          swatches: swatchUniforms,
          strength: 1,
          showOriginal,
          splitPos: activeSplitPos,
          bypassToneGates,
          broadMixerMode,
          colorGrading,
        });
      }
    });
    return () => window.cancelAnimationFrame(id);
    // Re-run only when zoom tier changes (other render params have their own effect)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, updateCanvasSize]);

  // Keep canvas fitted cleanly on window/pane resize
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const ro = new ResizeObserver(() => {
      updateCanvasSize();
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [updateCanvasSize]);

  // Render frame on any uniform / compare / peek change (zero texture re-upload)
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !imageElement) return;

    const showOriginal = isPeekingOriginal || compareMode === "before";
    const activeSplitPos =
      !isPeekingOriginal && compareMode === "split" ? splitPos : -1;

    renderer.render({
      swatches: swatchUniforms,
      strength: 1, // swatchUniforms deltas are already scaled by strength
      showOriginal,
      splitPos: activeSplitPos,
      bypassToneGates,
      broadMixerMode,
      colorGrading,
    });
  }, [
    imageElement,
    swatchUniforms,
    isPeekingOriginal,
    compareMode,
    splitPos,
    canvasCssSize,
    bypassToneGates,
    broadMixerMode,
    colorGrading,
  ]);

  // Split divider pointer dragging
  const handleSplitPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingSplit(true);
  };

  const handleSplitPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    setSplitPos(next);
  };

  const handleSplitPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (isDraggingSplit) {
      setIsDraggingSplit(false);
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore synthetic release failures
      }
    }
  };

  // Drag & drop handlers for standalone image loading
  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (mode !== "standalone") return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (mode !== "standalone") return;
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (mode !== "standalone") return;
    e.preventDefault();
    setIsDragOver(false);
    const imageFiles = Array.from(e.dataTransfer.files).filter(isSupportedImageFile);
    if (imageFiles.length === 0) return;
    triggerDropFlash();
    if (imageFiles.length >= 2 && onMultipleFilesSelected) {
      onMultipleFilesSelected(imageFiles);
    } else {
      onImageFileSelected(imageFiles[0]);
    }
  };

  const showingRefOverlay = Boolean(
    isPeekingReference && referenceThumbUrl && !isPeekingOriginal
  );
  const showingOriginalBadge =
    isPeekingOriginal || (!showingRefOverlay && compareMode === "before");

  const hoverLoupeData = (() => {
    if (!isPickingColor || !hoverSample) return null;
    const [r, g, b] = hoverSample.rgb;
    const [h, s, l] = rgbToHsl(r, g, b);
    const [, okC] = rgbToOklch(r, g, b);
    const isPerceptuallyNeutral = okC < 0.015;
    const hueName = isPerceptuallyNeutral ? "neutral" : getHueName(h, s);
    const castDetail = isPerceptuallyNeutral ? "" : describeHueDetail(h, s, l);
    const showDetail =
      Boolean(castDetail) && castDetail.toLowerCase() !== hueName.toLowerCase();
    return {
      hex: rgbToHex(hoverSample.rgb),
      hueName,
      isPerceptuallyNeutral,
      satPct: Math.round(s * 100),
      lumPct: Math.round(l * 100),
      castDetail,
      showDetail,
    };
  })();

  return (
    <div
      ref={containerRef}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{ backgroundColor: activeBackdropColor }}
      className="relative flex h-full w-full flex-1 items-center justify-center overflow-hidden select-none transition-colors duration-150"
    >
      {/* Subtle drag-over outline when an image is already loaded */}
      {imageSrc && isDragOver && mode === "standalone" && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-[14px] border border-dashed border-white/[0.4] bg-[#181818]/70 backdrop-blur-[2px]">
          <span className="rounded-[8px] border border-white/[0.16] bg-[#262626] px-3 py-1.5 text-[12px] font-medium text-[#e5e5e5]">
            {onMultipleFilesSelected
              ? "Drop one photo to replace. Drop multiple photos for a series."
              : "Drop photo to replace"}
          </span>
        </div>
      )}

      {/* Hidden file picker for standalone mode */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/tiff,image/*"
        multiple={Boolean(onMultipleFilesSelected)}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []).filter(isSupportedImageFile);
          if (files.length >= 2 && onMultipleFilesSelected) {
            onMultipleFilesSelected(files);
          } else if (files[0]) {
            onImageFileSelected(files[0]);
          }
          e.target.value = "";
        }}
      />

      {/* Empty standalone drop zone */}
      {!imageElement && !imageSrc && mode === "standalone" && (
        <motion.div
          animate={{
            scale: justDropped ? 0.985 : isDragOver ? 1.015 : 1,
          }}
          transition={{ type: "spring", stiffness: 420, damping: 28 }}
          className={`flex max-w-[380px] flex-col items-center rounded-[16px] border border-dashed px-8 py-9 text-center transition-colors duration-150 ${
            isDragOver
              ? "border-white/[0.42] bg-[#242424]"
              : "border-white/[0.14] bg-[#1d1d1d]"
          }`}
        >
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-[12px] border border-white/[0.1] bg-[#262626] text-[#d4d4d4]">
            <Upload className="h-5 w-5" strokeWidth={1.6} />
          </div>
          <h2 className="text-[14px] font-medium text-[#e5e5e5] [text-wrap:balance]">
            Drop a photo to analyze color harmony
          </h2>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[#737373]">
            Supports JPG, PNG, WebP, and TIFF. Processing runs locally in this app.
          </p>

          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="btn-primary-neutral flex h-9 items-center gap-1.5 rounded-[9px] px-4 text-[12px] font-semibold transition-all duration-150 hover:bg-[#f2f2f2] active:scale-[0.97]"
            >
              <ImageIcon className="h-3.5 w-3.5" strokeWidth={2} />
              Choose photo
            </button>

            <button
              type="button"
              onClick={onLoadSampleScene}
              className="btn-surface flex h-9 items-center rounded-[9px] bg-[#262626] px-3.5 text-[12px] font-medium text-[#d4d4d4] transition-all duration-150 hover:bg-[#2f2f2f] hover:text-[#f0f0f0] active:scale-[0.97]"
            >
              Load sample scene
            </button>
          </div>

          <p className="mt-3 text-[11px] text-[#666666]">
            Or press{" "}
            <kbd className="rounded-[4px] border border-white/[0.1] bg-[#252525] px-1.5 py-[1px] font-mono text-[10px] text-[#9a9a9a]">
              Ctrl+V
            </kbd>{" "}
            to paste from clipboard
          </p>
        </motion.div>
      )}

      {/* Loading / error state in Lightroom mode when image hasn't decoded yet */}
      {!imageElement && (mode === "lightroom" || Boolean(imageSrc)) && (
        <div className="flex flex-col items-center gap-2 text-center px-6">
          {loadError ? (
            <>
              <p className="text-[13px] font-medium text-[#e5e5e5]">
                Cannot load preview
              </p>
              <p className="text-[11px] text-[#737373] max-w-[340px]">{loadError}</p>
            </>
          ) : (
            <div className="h-[320px] w-[460px] max-w-[80%] rounded-[8px] border border-white/[0.06] skeleton-pulse" />
          )}
        </div>
      )}

      {/* Live WebGL2 / 2D Fallback Canvas Frame */}
      {imageElement && (
        <div
          onDoubleClick={handleStageDoubleClick}
          onPointerDown={handlePanPointerDown}
          onPointerMove={handlePanPointerMove}
          onPointerUp={handlePanPointerUp}
          onPointerCancel={handlePanPointerUp}
          className={`relative -translate-y-4 overflow-hidden transition-shadow duration-150 ${
            zoom > 1.01 && !isPickingColor
              ? isPanning
                ? "cursor-grabbing"
                : "cursor-grab"
              : ""
          } ${
            activeBackdropTone === "light"
              ? "shadow-[0_14px_38px_rgba(0,0,0,0.28),0_0_0_1px_rgba(0,0,0,0.16)]"
              : "shadow-[0_14px_40px_rgba(0,0,0,0.52),0_0_0_1px_rgba(255,255,255,0.06)]"
          } ${justDropped ? "ring-1 ring-white/50" : ""}`}
          style={{
            width: canvasCssSize.w || undefined,
            height: canvasCssSize.h || undefined,
          }}
        >
          <div
            className="relative h-full w-full"
            style={{
              transform:
                zoom > 1.001 || pan.x !== 0 || pan.y !== 0
                  ? `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`
                  : undefined,
              transformOrigin: "center center",
              willChange: zoom > 1.001 ? "transform" : undefined,
            }}
          >
          <canvas
            ref={canvasRef}
            onPointerMove={showingRefOverlay ? undefined : handleCanvasPointerMove}
            onPointerLeave={handleCanvasPointerLeave}
            onPointerDown={showingRefOverlay ? undefined : handleCanvasPointerDown}
            className={`block h-full w-full ${isPickingColor && !showingRefOverlay ? "cursor-crosshair" : ""}`}
            aria-label="Live color harmony preview"
          />

          {/* Crisp reference peek overlay */}
          {showingRefOverlay && referenceThumbUrl && (
            <div
              className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
              style={{ backgroundColor: activeBackdropColor }}
            >
              <img
                src={referenceThumbUrl}
                alt="Reference peek"
                draggable={false}
                className="h-full w-full object-contain select-none"
              />
            </div>
          )}

          {/* Live eyedropper floating color loupe */}
          {!showingRefOverlay && isPickingColor && hoverSample && hoverLoupeData && (
            <div
              className="pointer-events-none absolute z-30 flex max-w-[240px] flex-col gap-0.5 rounded-[7px] border border-white/[0.22] bg-[#141414]/92 px-2 py-1.5 shadow-[0_6px_18px_rgba(0,0,0,0.55)] backdrop-blur-sm"
              style={{
                left: Math.min(
                  Math.max(8, hoverSample.x + 14),
                  Math.max(8, canvasCssSize.w - 230)
                ),
                top:
                  hoverSample.y > 58
                    ? hoverSample.y - (hoverLoupeData.showDetail ? 48 : 36)
                    : Math.min(
                        Math.max(8, canvasCssSize.h - 48),
                        hoverSample.y + 18
                      ),
              }}
            >
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-white/[0.25]"
                  style={{ backgroundColor: hoverLoupeData.hex }}
                />
                <span className="font-mono text-[10px] uppercase text-[#e5e5e5] slashed-zero-data">
                  {hoverLoupeData.hex}
                </span>
                <span className="text-[9.5px] font-medium text-[#b5b5b5]">
                  {hoverLoupeData.hueName}
                </span>
                <span className="font-mono text-[9px] text-[#8a8a8a] tabular-nums-data">
                  {hoverLoupeData.isPerceptuallyNeutral
                    ? `L${hoverLoupeData.lumPct}%`
                    : `S${hoverLoupeData.satPct}% L${hoverLoupeData.lumPct}%`}
                </span>
              </div>
              {hoverLoupeData.showDetail && (
                <span className="truncate pl-5 text-[9px] leading-tight text-[#808080]">
                  {hoverLoupeData.castDetail}
                </span>
              )}
            </div>
          )}

          {/* Pick-mode status banner */}
          {!showingRefOverlay && isPickingColor && (
            <div className="pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 rounded-[6px] border border-white/[0.22] bg-[#141414]/88 px-2.5 py-1 text-[10px] font-medium text-[#e5e5e5] backdrop-blur-sm">
              {pickingTargetLabel
                ? `Click photo to replace ${pickingTargetLabel}. Esc to cancel.`
                : "Click photo to add swatch. Esc to finish."}
            </div>
          )}

          {/* Numbered swatch pins overlay for user-picked swatches */}
          {!showingRefOverlay &&
            (showPins || isPickingColor) &&
            swatches.map((sw, idx) => {
              if (!sw.samplePos) return null;
              const isFocused = focusedSwatchId === sw.id;
              const luma =
                0.299 * sw.rgb[0] + 0.587 * sw.rgb[1] + 0.114 * sw.rgb[2];
              return (
                <button
                  key={`pin-${sw.id}`}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onFocusSwatch(isFocused ? null : sw.id);
                  }}
                  onMouseEnter={() => onFocusSwatch(sw.id)}
                  onMouseLeave={() => onFocusSwatch(null)}
                  title={
                    sw.label
                      ? `#${idx + 1} ${sw.label} · ${rgbToHex(sw.rgb)}`
                      : `#${idx + 1} ${rgbToHex(sw.rgb)}`
                  }
                  style={{
                    left: `${sw.samplePos[0] * 100}%`,
                    top: `${sw.samplePos[1] * 100}%`,
                    backgroundColor: rgbToHex(sw.rgb),
                    color: luma > 142 ? "#141414" : "#f5f5f5",
                  }}
                  className={`absolute flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border text-[9px] font-semibold shadow-[0_2px_6px_rgba(0,0,0,0.6)] transition-transform duration-150 tabular-nums-data ${
                    isFocused
                      ? "z-20 scale-115 border-white"
                      : "z-10 border-white/80 hover:scale-110"
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}

          {/* Subtle corner status badge: ORIGINAL peek, REFERENCE peek, or 2D fallback */}
          </div>
          {showingOriginalBadge && (
            <div className="pointer-events-none absolute top-2.5 left-2.5 z-30 rounded-[5px] border border-white/[0.16] bg-[#141414]/82 px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-[#e5e5e5] backdrop-blur-[4px]">
              Original
            </div>
          )}

          {showingRefOverlay && (
            <div className="pointer-events-none absolute top-2.5 left-2.5 z-30 flex items-center gap-1.5 rounded-[5px] border border-white/[0.22] bg-[#141414]/86 px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-[#f0f0f0] backdrop-blur-[4px]">
              <span>Reference</span>
              <kbd className="rounded-[3px] border border-white/[0.16] bg-white/[0.08] px-1 py-[0.5px] font-mono text-[8.5px] font-normal tracking-normal text-[#c8c8c8]">
                R
              </kbd>
            </div>
          )}

          {isWebGLFallback && !showingRefOverlay && (
            <div className="pointer-events-none absolute top-2.5 right-2.5 rounded-[5px] border border-white/[0.12] bg-[#141414]/85 px-2 py-0.5 text-[10px] font-medium text-[#a3a3a3] backdrop-blur-[4px]">
              Live preview not available · 2D view
            </div>
          )}

          {/* Split compare interactive vertical divider */}
          {!isPeekingOriginal && !showingRefOverlay && compareMode === "split" && !isWebGLFallback && (
            <>
              <div className="pointer-events-none absolute top-2.5 left-2.5 rounded-[5px] border border-white/[0.12] bg-[#141414]/75 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-[0.08em] text-[#d4d4d4]">
                Before
              </div>
              <div className="pointer-events-none absolute top-2.5 right-2.5 rounded-[5px] border border-white/[0.12] bg-[#141414]/75 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-[0.08em] text-[#e5e5e5]">
                After
              </div>
              <div
                role="slider"
                tabIndex={0}
                aria-label="Before and after split divider"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(splitPos * 100)}
                onPointerDown={handleSplitPointerDown}
                onPointerMove={handleSplitPointerMove}
                onPointerUp={handleSplitPointerUp}
                onPointerCancel={handleSplitPointerUp}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") setSplitPos((p) => Math.max(0.02, p - 0.04));
                  if (e.key === "ArrowRight") setSplitPos((p) => Math.min(0.98, p + 0.04));
                }}
                style={{ left: `${splitPos * 100}%` }}
                className="group absolute inset-y-0 w-7 -translate-x-1/2 cursor-ew-resize touch-none"
              >
                <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-px bg-white/85 shadow-[0_0_6px_rgba(0,0,0,0.65)]" />
                <span className="pointer-events-none absolute top-1/2 left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-[#1a1a1a]/90 text-[#e5e5e5] shadow-[0_2px_8px_rgba(0,0,0,0.5)] transition-transform duration-150 group-hover:scale-105 group-active:scale-95">
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <path
                      d="M4 3L1.5 6L4 9M8 3L10.5 6L8 9"
                      stroke="currentColor"
                      strokeWidth="1.35"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {/* Floating Bottom Preview Toolbar */}
      {imageElement && (
        <div className="absolute bottom-3.5 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-[10px] border border-white/[0.1] bg-[#1e1e1e]/92 p-1 shadow-[0_6px_20px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-md">
          <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Compare view">
            {(
              [
                { id: "before", label: "Before" },
                { id: "after", label: "After" },
                { id: "split", label: "Split" },
              ] as const
            ).map((opt) => {
              const active =
                showingRefOverlay
                  ? false
                  : !isPeekingOriginal && compareMode === opt.id
                    ? true
                    : isPeekingOriginal && opt.id === "before";
              const disabled = isWebGLFallback && opt.id === "split";
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setCompareMode(opt.id);
                    if (isPeekingReference && onTogglePeekReference) {
                      onTogglePeekReference();
                    }
                  }}
                  aria-pressed={active}
                  className={`min-h-[28px] shrink-0 rounded-[6px] px-2.5 text-[11px] font-medium transition-colors duration-100 active:scale-95 ${
                    disabled
                      ? "cursor-not-allowed text-[#525252]"
                      : active
                        ? "bg-[#363636] text-[#f0f0f0] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]"
                        : "text-[#9a9a9a] hover:bg-white/[0.05] hover:text-[#d4d4d4]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {referenceThumbUrl && (
            <>
              <span className="h-4 w-px shrink-0 bg-white/[0.1]" aria-hidden="true" />
              <button
                type="button"
                onClick={onTogglePeekReference}
                disabled={!onTogglePeekReference}
                aria-pressed={Boolean(isPeekingReference)}
                title="Peek reference image (hold or press R)"
                className={`inline-flex min-h-[28px] shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[11px] font-medium transition-colors duration-100 active:scale-95 ${
                  !onTogglePeekReference
                    ? "cursor-default text-[#737373]"
                    : isPeekingReference
                      ? "bg-[#e5e5e5] text-[#141414]"
                      : "text-[#9a9a9a] hover:bg-white/[0.05] hover:text-[#e5e5e5]"
                }`}
              >
                <span>Ref</span>
                <kbd
                  className={`hidden rounded-[3px] px-1 py-[0.5px] font-mono text-[8.5px] leading-none sm:inline ${
                    isPeekingReference
                      ? "border border-black/15 bg-black/10 text-[#141414]/80"
                      : "border border-white/[0.12] bg-white/[0.05] text-[#8a8a8a]"
                  }`}
                >
                  R
                </kbd>
              </button>
            </>
          )}

          <span className="h-4 w-px shrink-0 bg-white/[0.1]" aria-hidden="true" />

          <button
            type="button"
            disabled={maxCustomReached && !isPickingColor}
            onClick={() => {
              if (!isPickingColor && isPeekingReference && onTogglePeekReference) {
                onTogglePeekReference();
              }
              onTogglePickingColor();
            }}
            aria-pressed={isPickingColor}
            title={
              maxCustomReached && !isPickingColor
                ? "Maximum 12 swatches reached"
                : "Click photo to add a custom swatch"
            }
            className={`inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium transition-colors duration-100 active:scale-95 ${
              maxCustomReached && !isPickingColor
                ? "cursor-not-allowed text-[#525252]"
                : isPickingColor
                  ? "bg-[#e5e5e5] text-[#141414]"
                  : "text-[#9a9a9a] hover:bg-white/[0.05] hover:text-[#e5e5e5]"
            }`}
          >
            <Pipette className="h-3.5 w-3.5" strokeWidth={1.7} />
            Pick
          </button>

          {swatches.some((s) => Boolean(s.samplePos)) && (
            <button
              type="button"
              onClick={() => setShowPins((v) => !v)}
              aria-pressed={showPins}
              title={showPins ? "Hide sample pins" : "Show sample pins"}
              className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] transition-colors duration-100 active:scale-95 ${
                showPins
                  ? "bg-[#363636] text-[#f0f0f0]"
                  : "text-[#737373] hover:bg-white/[0.05] hover:text-[#d4d4d4]"
              }`}
            >
              <MapPin className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          )}

          <span className="h-4 w-px shrink-0 bg-white/[0.1]" aria-hidden="true" />

          {/* Zoom controls */}
          <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Preview zoom">
            <button
              type="button"
              onClick={() => applyZoomAtPoint(zoom / 1.25)}
              disabled={zoom <= 1.01}
              aria-label="Zoom out"
              title="Zoom out (-)"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[#9a9a9a] transition-colors duration-100 hover:bg-white/[0.06] hover:text-[#e5e5e5] disabled:cursor-not-allowed disabled:text-[#4a4a4a]"
            >
              <ZoomOut className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              onClick={resetZoom}
              title={zoom > 1.01 ? "Reset zoom to fit (0)" : "Scroll or double-click photo to zoom"}
              className={`min-w-[38px] rounded-[5px] px-1 py-0.5 font-mono text-[10px] tabular-nums-data transition-colors duration-100 ${
                zoom > 1.01
                  ? "bg-white/[0.1] text-[#f0f0f0] hover:bg-white/[0.16]"
                  : "text-[#8a8a8a] hover:bg-white/[0.05] hover:text-[#d4d4d4]"
              }`}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => applyZoomAtPoint(zoom * 1.25)}
              disabled={zoom >= MAX_ZOOM - 0.01}
              aria-label="Zoom in"
              title="Zoom in (+)"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[#9a9a9a] transition-colors duration-100 hover:bg-white/[0.06] hover:text-[#e5e5e5] disabled:cursor-not-allowed disabled:text-[#4a4a4a]"
            >
              <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          </div>

          <span className="h-4 w-px shrink-0 bg-white/[0.1]" aria-hidden="true" />

          <div
            className="flex shrink-0 items-center gap-0.5"
            role="group"
            aria-label="Preview backdrop tone"
          >
            {BACKDROP_TONES.map((tone) => {
              const active = activeBackdropTone === tone.id;
              return (
                <button
                  key={tone.id}
                  type="button"
                  onClick={() => handleBackdropToneChange(tone.id)}
                  aria-label={tone.label}
                  aria-pressed={active}
                  title={tone.label}
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors duration-100 active:scale-95 ${
                    active
                      ? "bg-white/[0.1] ring-1 ring-white/75"
                      : "hover:bg-white/[0.06]"
                  }`}
                >
                  <span
                    className={`h-3 w-3 rounded-full border ${tone.swatchBorderClass}`}
                    style={{ backgroundColor: tone.color }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>

          <span className="hidden h-4 w-px shrink-0 bg-white/[0.1] lg:inline-block" aria-hidden="true" />

          <span className="hidden shrink-0 items-center gap-1.5 px-1 text-[10px] text-[#737373] lg:inline-flex">
            Hold
            <kbd className="rounded-[4px] border border-white/[0.12] bg-[#2a2a2a] px-1.5 py-[1px] font-mono text-[9px] text-[#a3a3a3]">
              Space
            </kbd>
          </span>

          {/* NFR-05 color-space approximation info trigger + origin-aware tooltip */}
          <div className="relative shrink-0">
            <button
              type="button"
              aria-label="Preview color space info"
              aria-expanded={showColorInfo}
              onClick={() => setShowColorInfo((v) => !v)}
              onMouseEnter={() => setShowColorInfo(true)}
              onMouseLeave={() => setShowColorInfo(false)}
              className="hit-expand flex h-7 w-7 items-center justify-center rounded-[6px] text-[#737373] transition-colors duration-150 hover:bg-white/[0.06] hover:text-[#d4d4d4] active:scale-95"
            >
              <Info className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>

            <AnimatePresence>
              {showColorInfo && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.94, y: 4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: 3 }}
                  transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                  style={{ transformOrigin: "bottom right" }}
                  className="pointer-events-none absolute right-0 bottom-full mb-2.5 w-[256px] rounded-[9px] border border-white/[0.12] bg-[#242424] px-3 py-2.5 text-left shadow-[0_10px_28px_rgba(0,0,0,0.55)]"
                >
                  <p className="text-[11px] font-medium text-[#e5e5e5]">
                    sRGB Preview
                  </p>
                  <p className="mt-1 text-[10px] leading-relaxed text-[#a3a3a3]">
                    This preview estimates shifts in sRGB. Lightroom Classic renders final output in ProPhoto RGB.
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      )}
    </div>
  );
}
