-- One-click calibration runner for ColorCode's WebGL2 preview engine.
-- Exports lossless 8-bit sRGB TIFF renders of `colorcode_cal_chart.png` across
-- Lightroom Classic's 8 Color Mixer (HSL) bands and Point Color extremes into
-- `calibration/renders/`, then restores the photo's original develop settings.

local LrApplication = import 'LrApplication'
local LrApplicationView = import 'LrApplicationView'
local LrDevelopController = import 'LrDevelopController'
local LrDialogs = import 'LrDialogs'
local LrExportSession = import 'LrExportSession'
local LrFileUtils = import 'LrFileUtils'
local LrLogger = import 'LrLogger'
local LrPathUtils = import 'LrPathUtils'
local LrProgressScope = import 'LrProgressScope'
local LrTasks = import 'LrTasks'

local PluginUtils = require 'PluginUtils'

local logger = LrLogger('ColorCode')
logger:enable("logfile")

local BANDS = PluginUtils.COLOR_MIXER_BANDS
local MIXER_PREFIXES = PluginUtils.COLOR_MIXER_PREFIXES

local function getOutputDir()
    local pluginDir = _PLUGIN.path
    local rootDir = LrPathUtils.parent(pluginDir)
    local calDir = LrPathUtils.child(rootDir, "calibration")
    return LrPathUtils.child(calDir, "renders")
end

local function buildZeroMixerSettings()
    local s = {}
    for _, prefix in ipairs(MIXER_PREFIXES) do
        for _, band in ipairs(BANDS) do
            s[prefix .. band] = 0
        end
    end
    s.ConvertToGrayscale = false
    return s
end

local function cloneTable(t)
    if type(t) ~= "table" then return t end
    local copy = {}
    for k, v in pairs(t) do
        copy[k] = cloneTable(v)
    end
    return copy
end

local function isFiniteNumber(v)
    return type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge
end

local function hasHueScale0to6(pointColors)
    if type(pointColors) ~= "table" then
        return false
    end
    for i = 1, #pointColors do
        local item = pointColors[i]
        if type(item) == "table" and isFiniteNumber(item.SrcHue) and item.SrcHue > 1 then
            return true
        end
    end
    return false
end

local function normalizeCommittedHue(srcHue, usesScale0to6)
    if usesScale0to6 or srcHue > 1 then
        return srcHue / 6
    end
    return srcHue
end

local function normalizePointColorsForApplySettings(pointColors, usesScale0to6)
    if type(pointColors) ~= "table" then
        return {}
    end
    local out = {}
    for i = 1, #pointColors do
        -- cloneTable preserves HueRange, SatRange, and LumRange when present.
        local item = cloneTable(pointColors[i])
        if type(item) == "table" and isFiniteNumber(item.SrcHue) then
            item.SrcHue = normalizeCommittedHue(item.SrcHue, usesScale0to6)
        end
        out[i] = item
    end
    return out
end

local function exportRender(photo, outDir, baseName)
    local exportSettings = {
        LR_format = "TIFF",
        LR_export_bitDepth = 8,
        LR_tiff_compressionMethod = "compressionMethod_None",
        LR_export_colorSpace = "sRGB",
        LR_size_doConstrain = false,
        LR_export_destinationType = "specificFolder",
        LR_export_destinationPathPrefix = outDir,
        LR_export_useSubfolder = false,
        LR_renamingTokensOn = true,
        LR_tokens = baseName,
        LR_collisionHandling = "overwrite",
        LR_metadata_keywordOptions = "lightroomHierarchical",
        LR_includeVideoFiles = false,
        LR_outputSharpeningOn = false,
    }

    local exportSession = LrExportSession({
        photosToExport = { photo },
        exportSettings = exportSettings,
    })

    local renderedPath = nil
    local errMsg = nil
    for _, rendition in exportSession:renditions() do
        local ok, pathOrErr = rendition:waitForRender()
        if ok then
            renderedPath = pathOrErr
        else
            errMsg = tostring(pathOrErr or "Unknown export error")
        end
    end

    if not renderedPath then
        return false, errMsg or "No rendition produced"
    end
    return true, renderedPath
end

local function clearPointColors(catalog, photo, useDevController)
    if useDevController and type(LrDevelopController.deletePointColorSwatch) == "function" then
        LrTasks.pcall(function()
            LrDevelopController.deletePointColorSwatch(true, nil, false)
        end)
        LrTasks.sleep(0.08)
    end
    local current = photo:getDevelopSettings().PointColors
    if type(current) == "table" and #current > 0 then
        local writeStatus = catalog:withWriteAccessDo("ColorCode Cal: Clear PC", function()
            photo:applyDevelopSettings({ PointColors = {} })
        end, { timeout = 15 })
        if writeStatus ~= "executed" then
            logger:error("withWriteAccessDo (ColorCode Cal: Clear PC) returned status: " .. tostring(writeStatus))
            error("Failed to clear Point Colors (catalog write status: " .. tostring(writeStatus) .. ")")
        end
        LrTasks.sleep(0.05)
    end
end

local function applyCalibrationCase(catalog, photo, caseDef, useDevController)
    local baseMixer = buildZeroMixerSettings()
    if caseDef.mixer then
        for k, v in pairs(caseDef.mixer) do
            baseMixer[k] = v
        end
    end

    clearPointColors(catalog, photo, useDevController)

    local mixerStatus = catalog:withWriteAccessDo("ColorCode Calibration: " .. caseDef.name, function()
        photo:applyDevelopSettings(baseMixer)
    end, { timeout = 15 })
    if mixerStatus ~= "executed" then
        logger:error("withWriteAccessDo (ColorCode Calibration: " .. caseDef.name .. ") returned status: " .. tostring(mixerStatus))
        error("Failed to apply calibration settings for " .. caseDef.name .. " (catalog write status: " .. tostring(mixerStatus) .. ")")
    end

    if caseDef.pointColor then
        if useDevController then
            -- Match RunColorCode.lua exactly: omit HueRange/SatRange/LumRange so LrC
            -- builds valid internal bounds, and scale SrcHue from 0..1 to 0..6.
            local swatch = {
                SrcHue = caseDef.pointColor.SrcHue * 6.0,
                SrcSat = caseDef.pointColor.SrcSat,
                SrcLum = caseDef.pointColor.SrcLum,
                HueShift = caseDef.pointColor.HueShift,
                SatScale = caseDef.pointColor.SatScale,
                LumScale = caseDef.pointColor.LumScale,
                RangeAmount = caseDef.pointColor.RangeAmount,
            }
            local dcOk, dcErr = LrTasks.pcall(function()
                LrDevelopController.addPointColorSwatch(swatch, false)
            end)
            LrTasks.sleep(0.18)
            local after = photo:getDevelopSettings().PointColors
            local count = (type(after) == "table") and #after or 0
            if not dcOk or count ~= 1 then
                logger:warn(string.format("PC %s: addPointColorSwatch ok=%s count=%d err=%s", caseDef.name, tostring(dcOk), count, tostring(dcErr)))
            end
        else
            local pcStatus = catalog:withWriteAccessDo("ColorCode Cal PC fallback: " .. caseDef.name, function()
                photo:applyDevelopSettings({ PointColors = { caseDef.pointColor } })
            end, { timeout = 15 })
            if pcStatus ~= "executed" then
                logger:error("withWriteAccessDo (ColorCode Cal PC fallback: " .. caseDef.name .. ") returned status: " .. tostring(pcStatus))
                error("Failed to apply Point Color fallback for " .. caseDef.name .. " (catalog write status: " .. tostring(pcStatus) .. ")")
            end
            LrTasks.sleep(0.10)
        end
    else
        LrTasks.sleep(0.04)
    end
end

local function buildCases()
    local cases = {
        { name = "baseline" },
    }

    -- All 8 Color Mixer Hue extremes (-100 and +100)
    for _, band in ipairs(BANDS) do
        local mNeg = {}
        mNeg["HueAdjustment" .. band] = -100
        table.insert(cases, { name = "mixer_H_" .. band .. "_m100", mixer = mNeg })

        local mPos = {}
        mPos["HueAdjustment" .. band] = 100
        table.insert(cases, { name = "mixer_H_" .. band .. "_p100", mixer = mPos })
    end

    -- Midpoint linearity checks (-50) & combined adjacent pair checks
    table.insert(cases, { name = "mixer_H_Red_m50", mixer = { HueAdjustmentRed = -50 } })
    table.insert(cases, { name = "mixer_H_Orange_m50", mixer = { HueAdjustmentOrange = -50 } })
    table.insert(cases, {
        name = "mixer_H_Red_m100_Orange_m100",
        mixer = { HueAdjustmentRed = -100, HueAdjustmentOrange = -100 },
    })
    table.insert(cases, {
        name = "mixer_H_Yellow_p100_Green_p100",
        mixer = { HueAdjustmentYellow = 100, HueAdjustmentGreen = 100 },
    })

    -- Saturation & Luminance extremes (check scaling & coupling)
    table.insert(cases, { name = "mixer_S_Red_p100", mixer = { SaturationAdjustmentRed = 100 } })
    table.insert(cases, { name = "mixer_S_Red_m100", mixer = { SaturationAdjustmentRed = -100 } })
    table.insert(cases, { name = "mixer_S_Blue_p100", mixer = { SaturationAdjustmentBlue = 100 } })
    table.insert(cases, { name = "mixer_L_Orange_p100", mixer = { LuminanceAdjustmentOrange = 100 } })
    table.insert(cases, { name = "mixer_L_Orange_m100", mixer = { LuminanceAdjustmentOrange = -100 } })

    -- Point Color checks: 15° warm orange-red (brick/skin neighborhood) & 210° sky blue
    local h15 = 15.0 / 360.0
    local h210 = 210.0 / 360.0
    table.insert(cases, { name = "pc_15_H_m100_R50",  pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift = -1.0, SatScale = 0.0, LumScale = 0.0, RangeAmount = 0.50 } })
    table.insert(cases, { name = "pc_15_H_p100_R50",  pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift =  1.0, SatScale = 0.0, LumScale = 0.0, RangeAmount = 0.50 } })
    table.insert(cases, { name = "pc_15_H_p50_R50",   pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift =  0.5, SatScale = 0.0, LumScale = 0.0, RangeAmount = 0.50 } })
    table.insert(cases, { name = "pc_15_H_p100_R25",  pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift =  1.0, SatScale = 0.0, LumScale = 0.0, RangeAmount = 0.25 } })
    table.insert(cases, { name = "pc_15_H_p100_R100", pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift =  1.0, SatScale = 0.0, LumScale = 0.0, RangeAmount = 1.00 } })
    table.insert(cases, { name = "pc_15_S_p100_R50",  pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift =  0.0, SatScale = 1.0, LumScale = 0.0, RangeAmount = 0.50 } })
    table.insert(cases, { name = "pc_15_L_p100_R50",  pointColor = { SrcHue = h15,  SrcSat = 0.45, SrcLum = 0.45, HueShift =  0.0, SatScale = 0.0, LumScale = 1.0, RangeAmount = 0.50 } })
    table.insert(cases, { name = "pc_210_H_p100_R50", pointColor = { SrcHue = h210, SrcSat = 0.45, SrcLum = 0.45, HueShift =  1.0, SatScale = 0.0, LumScale = 0.0, RangeAmount = 0.50 } })
    table.insert(cases, { name = "pc_210_H_m100_R50", pointColor = { SrcHue = h210, SrcSat = 0.45, SrcLum = 0.45, HueShift = -1.0, SatScale = 0.0, LumScale = 0.0, RangeAmount = 0.50 } })

    return cases
end

LrTasks.startAsyncTask(function()
    local catalog = LrApplication.activeCatalog()
    local photo = catalog:getTargetPhoto()
    if not photo then
        LrDialogs.message("ColorCode Calibrate", "Please select colorcode_cal_chart.png first.", "warning")
        return
    end

    local fileName = photo:getFormattedMetadata("fileName") or ""
    if not string.find(string.lower(fileName), "colorcode_cal_chart", 1, true) then
        local action = LrDialogs.confirm(
            "ColorCode Calibrate Engine",
            "Selected photo is '" .. fileName .. "', not colorcode_cal_chart.png.\n\n"
                .. "This script temporarily toggles all HSL Color Mixer sliders and Point Color swatches, "
                .. "exports 35 lossless TIFFs, then restores original settings.\n\n"
                .. "Continue with this photo anyway?",
            "Continue",
            "Cancel"
        )
        if action ~= "ok" then return end
    end

    local outDir = getOutputDir()
    local okDir, createdOrErr = LrTasks.pcall(LrFileUtils.createAllDirectories, outDir)
    if not okDir then
        logger:error("Failed to create output directory '" .. tostring(outDir) .. "': " .. tostring(createdOrErr))
        LrDialogs.message(
            "ColorCode Calibrate Error",
            "Could not create output directory:\n" .. tostring(outDir) .. "\n\nDetails: " .. tostring(createdOrErr),
            "warning"
        )
        return
    end
    -- LrFileUtils.createAllDirectories returns false when the directory already exists.
    if not createdOrErr and LrFileUtils.exists(outDir) ~= "directory" then
        logger:error("Failed to create output directory '" .. tostring(outDir) .. "': createAllDirectories returned " .. tostring(createdOrErr))
        LrDialogs.message(
            "ColorCode Calibrate Error",
            "Could not create output directory:\n" .. tostring(outDir) .. "\n\nCheck folder permissions and try again.",
            "warning"
        )
        return
    end

    -- Ensure Develop module is active so LrDevelopController.addPointColorSwatch matches live apply
    if LrApplicationView.getCurrentModuleName() ~= "develop" then
        LrApplicationView.switchToModule("develop")
        LrTasks.sleep(0.4)
    end

    -- Snapshot original settings so we restore cleanly at the end
    local originalDev = photo:getDevelopSettings()
    local savedRestore = buildZeroMixerSettings()
    for k, _ in pairs(savedRestore) do
        if originalDev[k] ~= nil then
            savedRestore[k] = originalDev[k]
        end
    end
    local origPc = cloneTable(originalDev.PointColors or {})
    local origPcScale0to6 = hasHueScale0to6(origPc)

    local useDevController = (LrApplicationView.getCurrentModuleName() == "develop")
        and (type(LrDevelopController) == "table")
        and (type(LrDevelopController.addPointColorSwatch) == "function")
    logger:info("CalibrateColorEngine start: photo=" .. fileName .. ", outDir=" .. outDir .. ", useDevController=" .. tostring(useDevController))

    local cases = buildCases()
    local progress = LrProgressScope({ title = "ColorCode: Calibrating Lightroom Engine" })
    local exported = 0
    local failures = {}

    local okAll, runErr = LrTasks.pcall(function()
        for i, caseDef in ipairs(cases) do
            if progress:isCanceled() then
                break
            end
            progress:setPortionComplete((i - 1) / #cases)
            progress:setCaption(string.format("[%d/%d] %s", i, #cases, caseDef.name))

            applyCalibrationCase(catalog, photo, caseDef, useDevController)
            local ok, info = exportRender(photo, outDir, caseDef.name)
            if ok then
                exported = exported + 1
                logger:info(string.format("Exported [%d/%d] %s -> %s", i, #cases, caseDef.name, tostring(info)))
            else
                table.insert(failures, caseDef.name .. ": " .. tostring(info))
                logger:warn("Export failed for " .. caseDef.name .. ": " .. tostring(info))
            end
        end
    end)

    -- Always restore original settings even if canceled or an error occurs
    local okRestore, restoreErr = LrTasks.pcall(function()
        clearPointColors(catalog, photo, useDevController)
        local restorePc = normalizePointColorsForApplySettings(origPc, origPcScale0to6)
        local restoreStatus = catalog:withWriteAccessDo("ColorCode Calibration: Restore Settings", function()
            photo:applyDevelopSettings(savedRestore)
            if #restorePc > 0 then
                photo:applyDevelopSettings({ PointColors = restorePc })
            end
        end, { timeout = 15 })
        if restoreStatus ~= "executed" then
            logger:error("withWriteAccessDo (ColorCode Calibration: Restore Settings) returned status: " .. tostring(restoreStatus))
            error("Failed to restore original settings (catalog write status: " .. tostring(restoreStatus) .. ")")
        end
    end)
    if not okRestore then
        logger:warn("Failed to restore original settings: " .. tostring(restoreErr))
    end

    progress:done()

    if not okAll then
        logger:error("Calibration aborted: " .. tostring(runErr))
        local errMsg = "Calibration stopped early:\n" .. tostring(runErr)
        if not okRestore then
            errMsg = errMsg .. "\n\nWarning: Could not restore original develop settings:\n" .. tostring(restoreErr)
        end
        LrDialogs.message("ColorCode Calibrate Error", errMsg, "warning")
        return
    end

    local restoreSummary = okRestore
        and "Original develop settings restored."
        or ("WARNING: Failed to restore original develop settings:\n" .. tostring(restoreErr))
    local msg = string.format(
        "Exported %d / %d calibration TIFFs to:\n%s\n\n%s",
        exported,
        #cases,
        outDir,
        restoreSummary
    )
    if #failures > 0 then
        msg = msg .. "\n\nFailures:\n" .. table.concat(failures, "\n")
    end
    LrDialogs.message("ColorCode Calibration Complete", msg, (#failures > 0 or not okRestore) and "warning" or "info")
end)
