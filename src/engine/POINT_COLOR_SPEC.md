# Lightroom Classic `PointColors` Specification

> **Verification Status:** **LIVE-VERIFIED** on Adobe Lightroom Classic (`DSC_0011.NEF`, RAW) via `ColorCode.lrplugin/InspectPointColors.lua` on `2026-12-29`.

## Crucial Discovery: Lua SDK vs. XMP Format

Lightroom Classic uses **two distinct representations** for Point Color data:

1. **Lua SDK (`photo:getDevelopSettings().PointColors` / `photo:applyDevelopSettings(...)`):** an array (1-indexed table) of **structured Lua dictionary tables** — *not* comma-separated strings!
2. **XMP Preset / Sidecar (`crs:PointColors`):** `<rdf:Seq><rdf:li>...</rdf:li></rdf:Seq>` containing 19-value comma-separated floating-point strings.

ColorCode emits **both** in `cc_out.json`:
- `pointColorTables`: native Lua SDK table objects (preferred and applied by `RunColorCode.lua`).
- `pointColors`: 19-value CSV strings (used for standalone `.xmp` preset export).

---

## Live-Verified Lua SDK Table Schema (`DSC_0011.NEF`)

Captured with one manual Point Color swatch set to **Hue Shift `+20`, Sat Shift `-10`, Lum Shift `+5`, Range `50`**:

```lua
PointColors = {
    [1] = {
        SrcHue = 0.50583200,      -- normalized 0..1 (stdHue / 360)
        SrcSat = 0.72239200,      -- normalized 0..1
        SrcLum = 0.06565580,      -- normalized 0..1
        HueShift = 0.20000000,    -- UI slider +20  -> +0.20 (-1..+1)
        SatScale = -0.10000000,   -- UI slider -10  -> -0.10 (-1..+1)
        LumScale = 0.05000000,    -- UI slider +5   -> +0.05 (-1..+1)
        RangeAmount = 0.50000000, -- UI slider  50  ->  0.50 ( 0.. 1)
        HueRange = {
            LowerNone = 0.00000000,
            LowerFull = 0.33000000,
            UpperFull = 0.67000000,
            UpperNone = 1.00000000,
        },
        SatRange = {
            LowerNone = 0.00000000,
            LowerFull = 0.54000000, -- SrcSat - 0.18 (clamped, 0.36 span)
            UpperFull = 0.90000000, -- SrcSat + 0.18
            UpperNone = 1.00000000,
        },
        LumRange = {
            LowerNone = 0.00000000,
            LowerFull = 0.10000000, -- clamped to 0.10 floor (0.36 span)
            UpperFull = 0.46000000, -- 0.10 + 0.36
            UpperNone = 1.00000000,
        },
    }
}
```

### Field Reference
| Key | Type | Observed Value / Range | Notes |
| :--- | :--- | :--- | :--- |
| `SrcHue` | `number` | `0.0 .. 1.0` | Source hue (`stdHue / 360`). |
| `SrcSat` | `number` | `0.0 .. 1.0` | Source saturation. |
| `SrcLum` | `number` | `0.0 .. 1.0` | Source luminance. |
| `HueShift` | `number` | `-1.0 .. 1.0` | UI slider ÷ 100 (`+20` → `0.20`). **Live-calibrated** `±1.0` = **`±35°`** in Linear ProPhoto HSV (`pc_15`: `±34.2°`, `pc_210`: `-36.0° / +35.1°`, `p50` = `+17.1°` exact 0.5× linearity). |
| `SatScale` | `number` | `-1.0 .. 1.0` | UI slider ÷ 100 (`-10` → `-0.10`). |
| `LumScale` | `number` | `-1.0 .. 1.0` | UI slider ÷ 100 (`+5` → `0.05`). |
| `RangeAmount` | `number` | `0.0 .. 1.0` | UI slider ÷ 100 (`50` → `0.50`). |
| `HueRange` | `table` | `{ LowerNone: 0, LowerFull: 0.33, UpperFull: 0.67, UpperNone: 1 }` | Symmetric default window. |
| `SatRange` | `table` | `{ LowerNone: 0, LowerFull, UpperFull, UpperNone: 1 }` | `0.36` full-band span centered around `SrcSat`. |
| `LumRange` | `table` | `{ LowerNone: 0, LowerFull, UpperFull, UpperNone: 1 }` | `0.36` full-band span centered around `SrcLum`, full band within `[0.10, 0.90]`. |
| `ColorVariance` | — | `nil` (not present on default swatch) | Omitted when unused. |

---

## Live-Calibrated Color Engine Findings (`2026-12-30`, 35 TIFF renders)

Measured via `ColorCode.lrplugin/CalibrateColorEngine.lua` on `calibration/colorcode_cal_chart.png` (lossless 8-bit sRGB TIFFs, analyzed in `calibration/measurements.json`):

### Working Space
- **Linear ProPhoto RGB HSV** (D65 linear sRGB → D50 linear ProPhoto RGB):
  - Pure hue rotation error dropped from **11.18 / 255 MAE** (sRGB) to **3.25 / 255 MAE** (ProPhoto Linear HSV).
  - Cosine-interpolated 8-knot Color Mixer model hits **0.80 / 255 MAE** across all 16 Hue renders × 3 saturation tiers (`0.04°` MAE on `Red -100 + Orange -100`, `1.13–1.40 / 255` MAE across photographic patches).
  - Preserving ProPhoto HSV `S` and `V` automatically reproduces the vivid crimson boost (`+43%` OKLCh chroma, `-0.03` OKLab lightness) seen on brick/terracotta/clock/skin patches.

### 8 Color Mixer Knots & Asymmetric `-100 / +100` Throws (Linear ProPhoto HSV)
| Band | Center (°) | `-100` Throw (°) | `+100` Throw (°) |
| :--- | ---: | ---: | ---: |
| Red | 0.0° | −30.0° | +30.0° |
| Orange | 30.0° | −30.0° | +30.0° |
| Yellow | 55.0° | −30.0° | +36.0° |
| Green | 97.0° | −36.0° | +48.0° |
| Aqua | 161.0° | −59.0° | +63.0° |
| Blue | 230.0° | −66.5° | +41.0° |
| Purple | 275.0° | −40.5° | +49.5° |
| Magenta | 329.0° | −49.5° | +30.0° |

### Point Color Calibration
- `HueShift = ±1.0`: **±35°** in Linear ProPhoto HSV (`pc_15`: `−34.2° / +34.2°`, `+50` = `+17.1°` linear; `pc_210`: `−36.0° / +35.1°`).
- Side effects on hue rotation: **`dS = 0.0%`**, **`dV = 0.1%`** in Linear ProPhoto HSV.
- `RangeAmount = 0.50`: **~50° FWHM** in Linear ProPhoto HSV (`sigma ≈ 0.062` normalized).
- `POINT_COLOR_SPEC.hueShiftScaleDeg` and `DEFAULT_HUE_SCALE_CALIBRATION.pointColorHueScaleDeg` updated from `60°` → **`35°`**.

---

## XMP 19-Value CSV Format (Standalone `.xmp` Export)

Used strictly inside `<crs:PointColors><rdf:Seq><rdf:li>...</rdf:li></rdf:Seq></crs:PointColors>` when generating downloadable `.xmp` presets from standalone mode. All serialization constants live in `src/engine/pointColorSerializer.ts`.
