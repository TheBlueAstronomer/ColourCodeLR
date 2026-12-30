# ColorCode Lightroom Classic Plugin (`ColorCode.lrplugin`)

Lua 5.1 plugin bridging **Adobe Lightroom Classic (13.0+)** with the **ColorCode** desktop application.

> Requires Lightroom Classic **13.0 or newer** (Point Color support).

## Installation

1. Open Lightroom Classic.
2. Go to **File -> Plug-in Manager...**.
3. Click **Add** in the bottom-left panel.
4. Select the `ColorCode.lrplugin` folder and click **Add Plug-in**.
5. Select **ColorCode** in the left list and open **ColorCode Settings**:
   - Click **Browse...** and select the compiled ColorCode executable:
     - **Windows:** `colorcode.exe`
     - **macOS:** `ColorCode.app/Contents/MacOS/colorcode`
   - Confirm the status line reports **Ready: executable found.**
   - Optionally check **Enable debug logging** while troubleshooting (`ColorCode.log` is written to `Documents/LrClassicLogs/`).
6. Click **Done**.

## Usage

1. Select a still photo in either the **Library** or **Develop** module.
2. Go to **File -> Plug-in Extras -> ColorCode...**.
3. Wait briefly while Lightroom exports a temporary sRGB JPEG preview (max long edge `1280px`) and opens ColorCode.
4. Choose a harmony, adjust strength / skin-tone protection / pinning / mode (`Append` or `Replace`), then click **Apply** (or press `Enter`).
5. Click **Cancel** (or close with `X` / `Esc`) to leave the photo and History stack untouched.
6. Use native **Undo** (`Ctrl+Z` / `Cmd+Z`) in Lightroom to revert the single `Apply ColorCode Grade` History step.

> Both temporary files (`cc_in_*.jpg` and `cc_out_*.json`) in the OS temp folder are automatically deleted on every exit path.

## Phase 0 Verification (`InspectPointColors.lua`)

Before trusting serialized `PointColors` strings in production on a new Lightroom Classic version:

1. Select a test photo in the **Develop** module.
2. Under **Color Mixer -> Point Color**, add a single swatch with recognizable shifts (e.g., Hue `+20`, Sat `-10`, Lum `+5`, Range `50`, Variance `0`).
3. Run **File -> Plug-in Extras -> ColorCode: Inspect PointColors**.
4. Open `Documents/LrClassicLogs/ColorCodeInspect.log` and inspect the logged raw string, token breakdown `[1..19]`, and `ColorVariance` value.
5. Compare the results against [`src/engine/POINT_COLOR_SPEC.md`](../src/engine/POINT_COLOR_SPEC.md) and update `src/engine/pointColorSerializer.ts` if any index or unit differs.

## Files

| File | Purpose |
| :--- | :--- |
| `Info.lua` | Plugin manifest (`LrSdkVersion = 13.0`) and `LrExportMenuItems` registration |
| `PluginInfoProvider.lua` | Plug-in Manager UI for executable path and debug logging |
| `RunColorCode.lua` | Async export, safe Windows/macOS execution, JSON decode, apply/undo, cleanup |
| `InspectPointColors.lua` | Phase 0 diagnostic utility logging raw `PointColors` tokens |
| `json.lua` | Self-contained Lua 5.1 JSON encoder/decoder (no external dependencies) |
