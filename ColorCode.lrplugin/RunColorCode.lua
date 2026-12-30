--
-- RunColorCode.lua
-- Main round-trip orchestrator for ColorCode for Lightroom Classic.
-- Supports single-photo Point Color planning and multi-photo Series Batch mode.
--

local LrApplication = import 'LrApplication'
local LrApplicationView = import 'LrApplicationView'
local LrDevelopController = import 'LrDevelopController'
local LrDialogs = import 'LrDialogs'
local LrExportSession = import 'LrExportSession'
local LrFileUtils = import 'LrFileUtils'
local LrFunctionContext = import 'LrFunctionContext'
local LrLogger = import 'LrLogger'
local LrPathUtils = import 'LrPathUtils'
local LrPrefs = import 'LrPrefs'
local LrProgressScope = import 'LrProgressScope'
local LrTasks = import 'LrTasks'

local json = require 'json'
local PluginUtils = require 'PluginUtils'

local trim = PluginUtils.trim
local normalizePath = PluginUtils.normalizePath

local logger = LrLogger('ColorCode')
logger:enable('logfile')

local function getPrefs()
    return LrPrefs.prefsForPlugin()
end

local function isDebugEnabled()
    local prefs = getPrefs()
    return prefs and prefs.enableDebugLog == true
end

local function logDebug(msg)
    if isDebugEnabled() then
        logger:info(tostring(msg))
    end
end

local function logError(msg)
    logger:error(tostring(msg))
end

local function safeDelete(path)
    if not path or path == "" then
        return
    end
    local ok, existsOrErr = LrTasks.pcall(LrFileUtils.exists, path)
    if not ok or existsOrErr ~= "file" then
        return
    end
    local delOk, delRes, delReason = LrTasks.pcall(LrFileUtils.delete, path)
    if not delOk then
        logDebug("Cleanup delete threw for " .. tostring(path) .. ": " .. tostring(delRes))
    elseif delRes == false then
        logDebug("Cleanup delete returned false for " .. tostring(path) .. ": " .. tostring(delReason))
    else
        logDebug("Deleted temp file: " .. tostring(path))
    end
end

local function writeTextFile(path, content)
    -- Lightroom Classic embeds Lua 5.1 (no LrFileUtils.writeFile); io.open on Windows
    -- uses the ANSI code page and can fail if the temp path has non-ASCII characters.
    if type(path) ~= "string" or path == "" then
        return false, "Invalid output file path (empty or non-string)."
    end
    if type(content) ~= "string" then
        return false, "Invalid file content (expected string)."
    end
    local file, openErr = io.open(path, "wb")
    if not file then
        if WIN_ENV and string.find(path, "[\128-\255]") then
            return false, string.format(
                "Unable to open non-ASCII Windows path '%s' for writing because Lightroom's Lua io.open uses the ANSI code page. Set TEMP/TMP to an ASCII-only folder and retry: %s",
                path,
                tostring(openErr or "unknown error")
            )
        end
        return false, string.format(
            "Unable to open '%s' for writing (check temp folder permissions): %s",
            path,
            tostring(openErr or "unknown error")
        )
    end
    local writeOk, writeErr = file:write(content)
    local closeOk, closeErr = file:close()
    if not writeOk then
        return false, tostring(writeErr or "failed to write file")
    end
    if not closeOk then
        return false, tostring(closeErr or "failed to close file")
    end
    return true, nil
end

local function shellQuotePosix(s)
    return "'" .. string.gsub(s, "'", "'\\''") .. "'"
end

local function shellQuoteWinCmd(s, label)
    if type(s) ~= "string" or s == "" then
        return nil, string.format("Invalid %s path (empty or non-string).", label or "argument")
    end
    -- Reject embedded double quotes and ASCII control characters (including CR/LF/NUL),
    -- which can break out of cmd.exe double-quoting or split commands.
    if string.find(s, '[%c"]') then
        return nil, string.format("Unsafe quote or control character in %s path.", label or "argument")
    end
    -- Double quotes do NOT prevent %VAR% expansion in cmd.exe. Step out of quotes
    -- as "^%" so cmd.exe skips variable expansion while the target process CRT
    -- CommandLineToArgvW parser still receives a literal '%' character. Double any
    -- backslashes immediately before each inserted quote so they do not escape it.
    local escaped = string.gsub(s, "(\\*)%%", function(slashes)
        return slashes .. slashes .. '"^%"'
    end)
    -- Double trailing backslashes so they do not escape the closing double quote.
    escaped = string.gsub(escaped, "(\\+)$", function(slashes)
        return slashes .. slashes
    end)
    return '"' .. escaped .. '"', nil
end

local function buildCommand(exePath, inPath, outPath, existingStatePath)
    if WIN_ENV then
        local qExe, err = shellQuoteWinCmd(exePath, "executable")
        if not qExe then return nil, err end
        local qIn, inErr = shellQuoteWinCmd(inPath, "input")
        if not qIn then return nil, inErr end
        local qOut, outErr = shellQuoteWinCmd(outPath, "output")
        if not qOut then return nil, outErr end
        -- FR-LR-05: Wrap the entire command in outer double quotes so cmd.exe
        -- preserves inner quotes when paths contain spaces.
        local cmd = qExe .. " --input " .. qIn .. " --output " .. qOut
        if existingStatePath and existingStatePath ~= "" then
            local qState, stateErr = shellQuoteWinCmd(existingStatePath, "existing-state")
            if not qState then return nil, stateErr end
            cmd = cmd .. " --existing-state " .. qState
        end
        return '"' .. cmd .. '"', nil
    end
    local cmd = shellQuotePosix(exePath)
        .. " --input " .. shellQuotePosix(inPath)
        .. " --output " .. shellQuotePosix(outPath)
    if existingStatePath and existingStatePath ~= "" then
        cmd = cmd .. " --existing-state " .. shellQuotePosix(existingStatePath)
    end
    return cmd, nil
end

local function buildBatchCommand(exePath, manifestPath, outPath)
    if WIN_ENV then
        local qExe, err = shellQuoteWinCmd(exePath, "executable")
        if not qExe then return nil, err end
        local qManifest, manErr = shellQuoteWinCmd(manifestPath, "manifest")
        if not qManifest then return nil, manErr end
        local qOut, outErr = shellQuoteWinCmd(outPath, "output")
        if not qOut then return nil, outErr end
        return '"' .. qExe .. " --batch-manifest " .. qManifest .. " --output " .. qOut .. '"', nil
    end
    return shellQuotePosix(exePath)
        .. " --batch-manifest " .. shellQuotePosix(manifestPath)
        .. " --output " .. shellQuotePosix(outPath), nil
end

local function makeUniqueSuffix(photo)
    local ts = os.time()
    local ms = math.floor(math.abs(os.clock() * 1000) % 1000)
    local rawId = photo and photo.localIdentifier or "photo"
    local localId = string.gsub(tostring(rawId), "[^%w_%-]", "")
    if localId == "" then
        localId = "photo"
    end
    return string.format("%d_%03d_%s", ts, ms, localId)
end

local function getPhotoLabel(photo, fallback)
    local ok, name = LrTasks.pcall(function()
        return photo:getFormattedMetadata("fileName")
    end)
    if ok and type(name) == "string" and name ~= "" then
        return name
    end
    return fallback or tostring(photo and photo.localIdentifier or "photo")
end

local function isFiniteNumber(v)
    return type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge
end

local function validateRangeTable(tbl, label)
    if type(tbl) ~= "table" then
        return false, label .. " is not a table"
    end
    local keys = { "LowerNone", "LowerFull", "UpperFull", "UpperNone" }
    for i = 1, #keys do
        local k = keys[i]
        if not isFiniteNumber(tbl[k]) then
            return false, label .. "." .. k .. " is not a finite number"
        end
    end
    return true
end

local function validatePointColorTables(tables)
    if type(tables) ~= "table" or #tables == 0 then
        return nil, "empty"
    end
    local requiredNums = { "SrcHue", "SrcSat", "SrcLum", "HueShift", "SatScale", "LumScale", "RangeAmount" }
    local requiredRanges = { "HueRange", "SatRange", "LumRange" }
    local valid = {}

    for i = 1, #tables do
        local entry = tables[i]
        if type(entry) ~= "table" then
            return nil, string.format("pointColorTables[%d] is not a table", i)
        end
        for j = 1, #requiredNums do
            local k = requiredNums[j]
            if not isFiniteNumber(entry[k]) then
                return nil, string.format("pointColorTables[%d].%s is not a finite number", i, k)
            end
        end
        for j = 1, #requiredRanges do
            local k = requiredRanges[j]
            local ok, err = validateRangeTable(entry[k], string.format("pointColorTables[%d].%s", i, k))
            if not ok then
                return nil, err
            end
        end
        -- Pure Point Color schema matching DSC_0011.NEF (no Variance).
        valid[#valid + 1] = {
            SrcHue = entry.SrcHue,
            SrcSat = entry.SrcSat,
            SrcLum = entry.SrcLum,
            HueShift = entry.HueShift,
            SatScale = entry.SatScale,
            LumScale = entry.LumScale,
            RangeAmount = entry.RangeAmount,
            HueRange = {
                LowerNone = entry.HueRange.LowerNone,
                LowerFull = entry.HueRange.LowerFull,
                UpperFull = entry.HueRange.UpperFull,
                UpperNone = entry.HueRange.UpperNone,
            },
            SatRange = {
                LowerNone = entry.SatRange.LowerNone,
                LowerFull = entry.SatRange.LowerFull,
                UpperFull = entry.SatRange.UpperFull,
                UpperNone = entry.SatRange.UpperNone,
            },
            LumRange = {
                LowerNone = entry.LumRange.LowerNone,
                LowerFull = entry.LumRange.LowerFull,
                UpperFull = entry.LumRange.UpperFull,
                UpperNone = entry.LumRange.UpperNone,
            },
        }
    end

    return valid, nil
end

local COLOR_MIXER_BANDS = PluginUtils.COLOR_MIXER_BANDS
local COLOR_MIXER_KEYS = {}
local COLOR_MIXER_KEY_SET = {}
do
    local prefixes = PluginUtils.COLOR_MIXER_PREFIXES
    for pIdx = 1, #prefixes do
        for bIdx = 1, #COLOR_MIXER_BANDS do
            local key = prefixes[pIdx] .. COLOR_MIXER_BANDS[bIdx]
            COLOR_MIXER_KEYS[#COLOR_MIXER_KEYS + 1] = key
            COLOR_MIXER_KEY_SET[key] = true
        end
    end
end

local function clampNumber(val, minVal, maxVal)
    if val < minVal then return minVal end
    if val > maxVal then return maxVal end
    return val
end

local function roundInt(val)
    if val >= 0 then
        return math.floor(val + 0.5)
    end
    return math.ceil(val - 0.5)
end

local COLOR_GRADING_SPECS = {
    SplitToningShadowHue = { min = 0, max = 359 },
    SplitToningShadowSaturation = { min = 0, max = 100 },
    SplitToningHighlightHue = { min = 0, max = 359 },
    SplitToningHighlightSaturation = { min = 0, max = 100 },
    ColorGradeMidtoneHue = { min = 0, max = 359 },
    ColorGradeMidtoneSat = { min = 0, max = 100 },
    ColorGradeBlending = { min = 0, max = 100 },
    SplitToningBalance = { min = -100, max = 100 },
}

local function validateColorGrading(tbl)
    if type(tbl) ~= "table" then
        return nil, "colorGrading is not a table"
    end
    local valid = {}
    local count = 0
    for k, spec in pairs(COLOR_GRADING_SPECS) do
        local v = tbl[k]
        if isFiniteNumber(v) then
            valid[k] = roundInt(clampNumber(v, spec.min, spec.max))
            count = count + 1
        end
    end
    if count == 0 then
        return nil, "empty"
    end
    return valid, nil
end

local function applyColorGradingToPhoto(catalog, photo, cgSettings, photoLabel)
    local labelSuffix = photoLabel and (" [" .. photoLabel .. "]") or ""
    local applyErr = nil
    local writeStatus = catalog:withWriteAccessDo("Apply ColorCode Grading", function()
        local ok, err = LrTasks.pcall(function()
            photo:applyDevelopSettings(cgSettings)
        end)
        if not ok then
            applyErr = err
        end
    end, { timeout = 5 })

    if writeStatus ~= "executed" then
        logError("withWriteAccessDo (Color Grading) returned status: " .. tostring(writeStatus) .. labelSuffix)
        return {
            ok = false,
            reason = "catalog busy",
            message = "Could not apply Color Grading changes because the Lightroom catalog is currently busy.",
        }
    end
    if applyErr then
        logError("photo:applyDevelopSettings (Color Grading) failed" .. labelSuffix .. ": " .. tostring(applyErr))
        return {
            ok = false,
            reason = tostring(applyErr),
            message = "Failed to apply Color Grading settings.\n\nDetails: " .. tostring(applyErr),
        }
    end

    logger:info(string.format(
        "Applied Color Grading%s: Sh=%s/%s Mid=%s/%s Hi=%s/%s Blend=%s Bal=%s",
        labelSuffix,
        tostring(cgSettings.SplitToningShadowHue),
        tostring(cgSettings.SplitToningShadowSaturation),
        tostring(cgSettings.ColorGradeMidtoneHue),
        tostring(cgSettings.ColorGradeMidtoneSat),
        tostring(cgSettings.SplitToningHighlightHue),
        tostring(cgSettings.SplitToningHighlightSaturation),
        tostring(cgSettings.ColorGradeBlending),
        tostring(cgSettings.SplitToningBalance)
    ))
    return { ok = true }
end

local function validateColorMixer(tbl)
    if type(tbl) ~= "table" then
        return nil, "colorMixer is not a table"
    end
    local valid = {}
    local count = 0
    for k, v in pairs(tbl) do
        if COLOR_MIXER_KEY_SET[k] and isFiniteNumber(v) then
            local clamped = roundInt(clampNumber(v, -100, 100))
            if clamped ~= 0 then
                valid[k] = clamped
                count = count + 1
            end
        end
    end
    if count == 0 then
        return nil, "empty"
    end
    return valid, nil
end

local function applyColorMixerToPhoto(catalog, photo, mixerDeltas, applyMode, photoLabel)
    local labelSuffix = photoLabel and (" [" .. photoLabel .. "]") or ""
    local applyErr = nil
    local writeStatus = catalog:withWriteAccessDo("Apply ColorCode Mixer", function()
        local settings = {}
        if applyMode == "replace" then
            for i = 1, #COLOR_MIXER_KEYS do
                local key = COLOR_MIXER_KEYS[i]
                settings[key] = mixerDeltas[key] or 0
            end
        else
            local existing = photo:getDevelopSettings() or {}
            for key, delta in pairs(mixerDeltas) do
                local cur = tonumber(existing[key]) or 0
                settings[key] = roundInt(clampNumber(cur + delta, -100, 100))
            end
        end

        local ok, err = LrTasks.pcall(function()
            photo:applyDevelopSettings(settings)
        end)
        if not ok then
            applyErr = err
        end
    end, { timeout = 5 })

    if writeStatus ~= "executed" then
        logError("withWriteAccessDo (Color Mixer) returned status: " .. tostring(writeStatus) .. labelSuffix)
        return {
            ok = false,
            reason = "catalog busy",
            message = "Could not apply ColorCode Mixer changes because the Lightroom catalog is currently busy.",
        }
    end

    if applyErr then
        logError("photo:applyDevelopSettings (Color Mixer) failed" .. labelSuffix .. ": " .. tostring(applyErr))
        return {
            ok = false,
            reason = tostring(applyErr),
            message = "Failed to apply Color Mixer settings to the photo.\n\nDetails: " .. tostring(applyErr),
        }
    end

    local sortedKeys = {}
    for k in pairs(mixerDeltas) do
        sortedKeys[#sortedKeys + 1] = k
    end
    table.sort(sortedKeys)
    local parts = {}
    for i = 1, #sortedKeys do
        local k = sortedKeys[i]
        parts[#parts + 1] = string.format("%s=%d", k, mixerDeltas[k])
    end
    logger:info(string.format(
        "Applied Color Mixer%s (mode=%s): %s",
        labelSuffix,
        applyMode,
        table.concat(parts, ", ")
    ))
    return { ok = true }
end

local function validatePointColors(pointColors)
    if type(pointColors) ~= "table" or #pointColors == 0 then
        return nil, "empty"
    end
    local valid = {}
    for i = 1, #pointColors do
        local entry = pointColors[i]
        if type(entry) ~= "string" or trim(entry) == "" then
            return nil, string.format("pointColors[%d] is not a non-empty string", i)
        end
        valid[i] = entry
    end
    return valid, nil
end

local function circularHueDistance(h1, h2)
    local a = h1 % 1
    local b = h2 % 1
    local d = math.abs(a - b)
    if d > 0.5 then
        d = 1 - d
    end
    return d
end

local function normalizeCommittedHue(srcHue, usesScale0to6)
    if usesScale0to6 or srcHue > 1 then
        return srcHue / 6
    end
    return srcHue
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

-- Compares incoming 0..1 pointColorTables against committed Lightroom PointColors.
-- Returns matchedCount, mergedList, droppedList, exactMatchedMap, droppedNearest.
local function classifyCommittedPointColors(incoming, committed, usesScale0to6)
    local exactMatched = {}
    local committedClaimed = {}
    local matchedCount = 0

    -- Pass 1: 1-to-1 exact/rounded match (<= 3.6 deg hue, <= 0.03 S/L)
    for i = 1, #incoming do
        local inc = incoming[i]
        local bestJ, bestScore
        for j = 1, #committed do
            if not committedClaimed[j] then
                local item = committed[j]
                if type(item) == "table"
                    and isFiniteNumber(item.SrcHue)
                    and isFiniteNumber(item.SrcSat)
                    and isFiniteNumber(item.SrcLum)
                then
                    local cH = normalizeCommittedHue(item.SrcHue, usesScale0to6)
                    local dH = circularHueDistance(inc.SrcHue, cH)
                    local dS = math.abs(inc.SrcSat - item.SrcSat)
                    local dL = math.abs(inc.SrcLum - item.SrcLum)
                    if dH <= 0.01 and dS <= 0.03 and dL <= 0.03 then
                        local score = (dH / 0.01) + (dS / 0.03) + (dL / 0.03)
                        if not bestScore or score < bestScore then
                            bestJ, bestScore = j, score
                        end
                    end
                end
            end
        end
        if bestJ then
            committedClaimed[bestJ] = true
            exactMatched[i] = bestJ
            matchedCount = matchedCount + 1
        end
    end

    -- Pass 2: remaining swatches are near-duplicate merged or dropped.
    -- Live-observed LrC addPointColorSwatch merge points:
    --   10:49:54 [1] vs [2]: dH=0.0028 (1.0 deg), dS=0.0652, dL=0.0294 -> merged [2]
    --   11:01:15 [1] vs [2]: dH=0.0095 (3.4 deg), dS=0.0841, dL=0.0863 -> merged [2]
    -- Control pairs kept in 11:01:15:
    --   [4] vs [5]: dH=0.0067, dS=0.1191, dL=0.2941 (well above L=0.12)
    --   [3] vs [4]: dH=0.0378, dS=0.1298, dL=0.1020 (well above H=0.025)
    local NEAR_DUP_H = 0.025 -- 9 deg
    local NEAR_DUP_S = 0.12
    local NEAR_DUP_L = 0.12
    local merged = {}
    local dropped = {}
    local droppedNearest = {}
    for i = 1, #incoming do
        if not exactMatched[i] then
            local inc = incoming[i]
            local bestJ, bestScore, bestDH, bestDS, bestDL
            local nearJ, nearScore, nearDH, nearDS, nearDL
            for j = 1, #committed do
                local item = committed[j]
                if type(item) == "table"
                    and isFiniteNumber(item.SrcHue)
                    and isFiniteNumber(item.SrcSat)
                    and isFiniteNumber(item.SrcLum)
                then
                    local cH = normalizeCommittedHue(item.SrcHue, usesScale0to6)
                    local dH = circularHueDistance(inc.SrcHue, cH)
                    local dS = math.abs(inc.SrcSat - item.SrcSat)
                    local dL = math.abs(inc.SrcLum - item.SrcLum)
                    local score = (dH / NEAR_DUP_H) + (dS / NEAR_DUP_S) + (dL / NEAR_DUP_L)
                    if not nearScore or score < nearScore then
                        nearJ, nearScore, nearDH, nearDS, nearDL = j, score, dH, dS, dL
                    end
                    if dH <= NEAR_DUP_H and dS <= NEAR_DUP_S and dL <= NEAR_DUP_L then
                        if not bestScore or score < bestScore then
                            bestJ, bestScore, bestDH, bestDS, bestDL = j, score, dH, dS, dL
                        end
                    end
                end
            end
            if bestJ then
                merged[#merged + 1] = {
                    incomingIdx = i,
                    committedIdx = bestJ,
                    dH = bestDH,
                    dS = bestDS,
                    dL = bestDL,
                }
            else
                dropped[#dropped + 1] = i
                if nearJ then
                    droppedNearest[i] = {
                        committedIdx = nearJ,
                        dH = nearDH,
                        dS = nearDS,
                        dL = nearDL,
                    }
                end
            end
        end
    end

    return matchedCount, merged, dropped, exactMatched, droppedNearest
end

local function countAndLogPointColors(photo, label)
    local s = photo:getDevelopSettings()
    local pc = s and s.PointColors
    local n = type(pc) == "table" and #pc or 0
    logger:info(string.format("%s: PointColors count=%d", label, n))
    if type(pc) == "table" then
        for i = 1, n do
            local item = pc[i]
            if type(item) == "table" then
                logger:info(string.format(
                    "  committed[%d] SrcH=%.4f SrcS=%.4f SrcL=%.4f dH=%.4f dS=%.4f dL=%.4f",
                    i,
                    tonumber(item.SrcHue) or -1,
                    tonumber(item.SrcSat) or -1,
                    tonumber(item.SrcLum) or -1,
                    tonumber(item.HueShift) or 0,
                    tonumber(item.SatScale) or 0,
                    tonumber(item.LumScale) or 0
                ))
            end
        end
    end
    return n, pc
end

local function logIncomingPointColors(validPointColors)
    for i = 1, #validPointColors do
        local e = validPointColors[i]
        local extra = ""
        if math.abs(e.RangeAmount - 0.5) >= 0.005 then
            extra = extra .. string.format(" Rng=%.2f", e.RangeAmount)
        end
        logger:info(string.format(
            "  [%d] SrcH=%.4f SrcS=%.4f SrcL=%.4f dH=%.4f dS=%.4f dL=%.4f%s",
            i, e.SrcHue, e.SrcSat, e.SrcLum, e.HueShift, e.SatScale, e.LumScale, extra
        ))
    end
end

-- Shared live-verified Point Color apply helper used by both single-photo and batch workflows.
local function applyPointColorsToPhoto(catalog, photo, validPointColors, useDevControllerApi, applyMode, contextLabel)
    local prefix = contextLabel and ("[" .. contextLabel .. "] ") or ""
    local sentCount = #validPointColors
    local existingCount = 0
    local preSettings = photo:getDevelopSettings()
    local prePc = preSettings and preSettings.PointColors
    if type(prePc) == "table" then
        existingCount = #prePc
    end
    local expectedTotal = (applyMode == "replace") and sentCount or (existingCount + sentCount)

    -- Prefer official LrC 13.2+ LrDevelopController.addPointColorSwatch API when
    -- available in Develop module with structured tables; otherwise use applyDevelopSettings.
    -- In replace mode, also require deletePointColorSwatch so older builds don't append instead.
    local usedDevController = false
    local devControllerCommitted = false
    local appliedVia = "applyDevelopSettings"
    local afterCount = 0
    local afterPc = nil
    local inDevelop = LrApplicationView.getCurrentModuleName() == "develop"

    if useDevControllerApi
        and inDevelop
        and type(LrDevelopController.addPointColorSwatch) == "function"
        and (applyMode ~= "replace" or type(LrDevelopController.deletePointColorSwatch) == "function")
    then
        usedDevController = true
        logger:info(prefix .. "Using LrDevelopController.addPointColorSwatch API (Develop module).")
        local dcOk, dcErr = LrTasks.pcall(function()
            if applyMode == "replace" then
                LrDevelopController.deletePointColorSwatch(true, nil, false)
                LrTasks.sleep(0.08)
            end
            for i = 1, #validPointColors do
                local e = validPointColors[i]
                -- Omit HueRange/SatRange/LumRange so Lightroom Classic computes valid
                -- internal bounds for every SrcLum/SrcSat automatically (avoiding the
                -- "LumRange::UpperFull should be a number b/w ... and 1" rejection).
                local swatch = {
                    -- LrDevelopController.addPointColorSwatch expects SrcHue in 0..6
                    SrcHue = e.SrcHue * 6,
                    SrcSat = e.SrcSat,
                    SrcLum = e.SrcLum,
                    HueShift = e.HueShift,
                    SatScale = e.SatScale,
                    LumScale = e.LumScale,
                    RangeAmount = e.RangeAmount,
                }
                LrDevelopController.addPointColorSwatch(swatch, false)
                LrTasks.sleep(0.08)
            end
        end)
        if not dcOk then
            logError(prefix .. "LrDevelopController.addPointColorSwatch failed: " .. tostring(dcErr))
            LrTasks.sleep(0.25)
            afterCount, afterPc = countAndLogPointColors(photo, prefix .. "After LrDevelopController error")
            if applyMode == "append" and afterCount > existingCount then
                devControllerCommitted = true
                appliedVia = "LrDevelopController"
                logger:warn(string.format(
                    "%sKeeping %d newly committed swatch(es) from LrDevelopController instead of falling back to applyDevelopSettings.",
                    prefix,
                    afterCount - existingCount
                ))
            else
                usedDevController = false
            end
        else
            LrTasks.sleep(0.25)
            afterCount, afterPc = countAndLogPointColors(photo, prefix .. "After LrDevelopController")
            if applyMode == "replace" then
                devControllerCommitted = afterCount > 0
            elseif afterCount > existingCount then
                devControllerCommitted = true
            elseif afterCount == existingCount and type(afterPc) == "table" then
                local _, _, preDropped = classifyCommittedPointColors(validPointColors, afterPc, hasHueScale0to6(afterPc))
                if #preDropped == 0 then
                    devControllerCommitted = true
                    logger:info(prefix .. "All incoming swatches are already covered by existing/merged PointColors swatches; skipping applyDevelopSettings fallback.")
                end
            end
            if devControllerCommitted then
                appliedVia = "LrDevelopController"
            end
        end
    end

    -- Never fall back to applyDevelopSettings if addPointColorSwatch committed any
    -- swatches (even if Lightroom deduplicated near-duplicates), because mixing
    -- applyDevelopSettings (0..1 SrcHue) onto live 0..6 Develop state clobbers them.
    if not usedDevController or not devControllerCommitted then
        if usedDevController then
            logger:info(string.format(
                "%sLrDevelopController committed no new swatches (mode=%s, existing=%d, actualAfter=%d); falling back to applyDevelopSettings.",
                prefix, applyMode, existingCount, afterCount
            ))
        end
        if applyMode == "append" and hasHueScale0to6(prePc) then
            logger:warn(prefix .. "Existing PointColors use 0..6 SrcHue scale; refusing to mix 0..1 applyDevelopSettings swatches in append mode.")
            return {
                ok = false,
                reason = "scale_mismatch",
                message = "Cannot safely append using the legacy fallback because existing Point Color swatches use Lightroom's 0..6 hue scale.\n\nPlease switch to the Develop module, use Replace mode, or clear existing Point Color swatches first.",
            }
        end
        appliedVia = "applyDevelopSettings"
        local applyErr = nil
        local writeStatus = catalog:withWriteAccessDo("Apply ColorCode Grade", function()
            -- Note: LrDevelopController.addPointColorSwatch uses SrcHue in 0..6,
            -- whereas applyDevelopSettings echoes raw 0..1 (live-verified on DSC_0011.NEF).
            -- Keep 0..1 here and avoid mixing both APIs on the same photo.
            local newPointColors = {}

            if applyMode == "replace" then
                for i = 1, #validPointColors do
                    newPointColors[i] = validPointColors[i]
                end
            else
                if type(prePc) == "table" then
                    for i = 1, #prePc do
                        newPointColors[#newPointColors + 1] = prePc[i]
                    end
                end
                for i = 1, #validPointColors do
                    newPointColors[#newPointColors + 1] = validPointColors[i]
                end
            end

            expectedTotal = #newPointColors

            local ok, err = LrTasks.pcall(function()
                photo:applyDevelopSettings({ PointColors = newPointColors })
            end)
            if not ok then
                applyErr = err
                return
            end
        end, { timeout = 5 })

        if writeStatus ~= "executed" then
            logError(prefix .. "withWriteAccessDo returned status: " .. tostring(writeStatus))
            return {
                ok = false,
                reason = "catalog_busy",
                message = "Could not apply ColorCode changes because the Lightroom catalog is currently busy.\n\nPlease try again in a moment.",
            }
        end

        if applyErr then
            logError(prefix .. "photo:applyDevelopSettings failed: " .. tostring(applyErr))
            return {
                ok = false,
                reason = "apply_error",
                message = "Failed to apply Point Color settings to the photo.\n\nDetails: " .. tostring(applyErr),
            }
        end

        -- Wait briefly for catalog transaction commit before reading back committed count
        LrTasks.sleep(0.25)
        afterCount, afterPc = countAndLogPointColors(photo, prefix .. "After applyDevelopSettings")
    end

    logger:info(string.format(
        "%sApply summary: existing=%d, sent=%d, expected=%d, actualAfter=%d, via=%s",
        prefix,
        existingCount,
        sentCount,
        expectedTotal,
        afterCount,
        appliedVia
    ))

    local mergedCount = 0
    local preExistingCovered = 0
    local dropped = {}
    local hasUnexplainedDrop = false
    local droppedText = ""
    local canInspect = false

    if afterCount < expectedTotal then
        local missingCount = expectedTotal - afterCount
        canInspect = useDevControllerApi and type(afterPc) == "table"
        if canInspect then
            local usesScale0to6 = (appliedVia == "LrDevelopController")
            local _, merged, droppedList, exactMatched, droppedNearest =
                classifyCommittedPointColors(validPointColors, afterPc, usesScale0to6)
            mergedCount = #merged
            dropped = droppedList
            if applyMode == "append" and existingCount > 0 and type(prePc) == "table" then
                local _, preMerged, _, preExact = classifyCommittedPointColors(validPointColors, prePc, usesScale0to6)
                local preCoveredSet = {}
                for i in pairs(preExact) do
                    preCoveredSet[i] = true
                end
                for i = 1, #preMerged do
                    preCoveredSet[preMerged[i].incomingIdx] = true
                end
                for i in pairs(exactMatched) do
                    if preCoveredSet[i] then
                        preExistingCovered = preExistingCovered + 1
                    end
                end
            end
            if #merged > 0 then
                local mergedParts = {}
                for i = 1, #merged do
                    local m = merged[i]
                    mergedParts[i] = string.format(
                        "[%d]~>committed[%d] (dH=%.4f dS=%.4f dL=%.4f)",
                        m.incomingIdx, m.committedIdx, m.dH, m.dS, m.dL
                    )
                end
                logger:info(string.format(
                    "%sLightroom merged %d near-duplicate swatch(es): %s",
                    prefix, #merged, table.concat(mergedParts, "; ")
                ))
            end
            if preExistingCovered > 0 then
                logger:info(string.format(
                    "%sLightroom reused %d existing swatch(es) matching incoming PointColors.",
                    prefix, preExistingCovered
                ))
            end
            local explainedMissing = #merged + preExistingCovered
            if #dropped > 0 or missingCount > explainedMissing then
                hasUnexplainedDrop = true
                local droppedParts = {}
                for i = 1, #dropped do
                    droppedParts[i] = string.format("[%d]", dropped[i])
                end
                droppedText = (#droppedParts > 0) and table.concat(droppedParts, ", ") or "unexplained"
                logger:warn(string.format(
                    "%sLightroom kept %d of %d PointColors swatches (dropped: %s; merged near-duplicates: %d; matched existing: %d).",
                    prefix, afterCount, expectedTotal, droppedText, #merged, preExistingCovered
                ))
                for i = 1, #dropped do
                    local idx = dropped[i]
                    local nearest = droppedNearest[idx]
                    if nearest then
                        logger:warn(string.format(
                            "%s  dropped[%d] nearest committed[%d]: dH=%.4f (%.1f deg), dS=%.4f, dL=%.4f",
                            prefix, idx, nearest.committedIdx, nearest.dH, nearest.dH * 360, nearest.dS, nearest.dL
                        ))
                    end
                end
            else
                logger:info(string.format(
                    "%sLightroom kept %d of %d PointColors swatches (%d near-duplicate swatch(es) merged, %d matched existing swatch(es); no distinct swatches dropped).",
                    prefix, afterCount, expectedTotal, #merged, preExistingCovered
                ))
            end
        else
            hasUnexplainedDrop = true
            logger:warn(string.format(
                "%sLightroom kept %d of %d PointColors swatches (dropped %d).",
                prefix, afterCount, expectedTotal, missingCount
            ))
        end
    end

    return {
        ok = true,
        appliedVia = appliedVia,
        existingCount = existingCount,
        sentCount = sentCount,
        expectedTotal = expectedTotal,
        afterCount = afterCount,
        mergedCount = mergedCount,
        preExistingCovered = preExistingCovered,
        dropped = dropped,
        hasUnexplainedDrop = hasUnexplainedDrop,
        droppedText = droppedText,
        canInspect = canInspect,
    }
end

local function readAndDecodeOutput(outPath, cmd, exitStatus)
    if LrFileUtils.exists(outPath) ~= "file" then
        if exitStatus == 0 then
            logDebug("No output file produced and exit status is 0; treating as cancel.")
            return nil, "cancel"
        end
        logError(string.format(
            "ColorCode exited with non-zero status (%s) and no output file (%s). Command: %s",
            tostring(exitStatus),
            tostring(outPath),
            tostring(cmd)
        ))
        LrDialogs.message(
            "ColorCode",
            string.format(
                "ColorCode stopped (code %s) with no results.\n\nTurn on debug logging in Plug-in Manager and check ColorCode.log.",
                tostring(exitStatus)
            ),
            "warning"
        )
        return nil, "error"
    end

    local readOk, rawJson = LrTasks.pcall(LrFileUtils.readFile, outPath)
    if not readOk or type(rawJson) ~= "string" then
        logError("Failed to read output JSON file: " .. tostring(rawJson))
        LrDialogs.message(
            "ColorCode",
            "Cannot read the ColorCode output file. No changes applied.",
            "warning"
        )
        return nil, "error"
    end

    logDebug("Output JSON length: " .. tostring(#rawJson) .. " bytes")

    local decodeOk, result = pcall(json.decode, rawJson)
    if not decodeOk or type(result) ~= "table" then
        logError("Failed to decode output JSON: " .. tostring(result))
        LrDialogs.message(
            "ColorCode",
            "ColorCode returned invalid JSON. No changes applied.",
            "warning"
        )
        return nil, "error"
    end

    if exitStatus ~= 0 then
        logError(string.format(
            "ColorCode exited with non-zero status (%s) despite writing output file; refusing to apply.",
            tostring(exitStatus)
        ))
        LrDialogs.message(
            "ColorCode",
            string.format(
                "ColorCode stopped with error code %s. No changes applied.",
                tostring(exitStatus)
            ),
            "warning"
        )
        return nil, "error"
    end

    if result.applied ~= true then
        logDebug("Output payload has applied ~= true; treating as clean cancel.")
        return nil, "cancel"
    end

    return result, nil
end

local function inspectExistingGrade(photo)
    local dev = photo:getDevelopSettings() or {}
    local mixerCount = 0
    for i = 1, #COLOR_MIXER_KEYS do
        local k = COLOR_MIXER_KEYS[i]
        local v = tonumber(dev[k]) or 0
        if v ~= 0 then
            mixerCount = mixerCount + 1
        end
    end

    local pc = dev.PointColors
    local pcCount = (type(pc) == "table") and #pc or 0

    local hasCg = ((tonumber(dev.SplitToningShadowSaturation) or 0) > 0)
        or ((tonumber(dev.SplitToningHighlightSaturation) or 0) > 0)
        or ((tonumber(dev.ColorGradeMidtoneSat) or 0) > 0)

    local lastApplied = nil
    local okProp, rawProp = LrTasks.pcall(function()
        return photo:getPropertyForPlugin(_PLUGIN, "lastAppliedJson")
    end)
    if okProp and type(rawProp) == "string" and rawProp ~= "" then
        local okDec, parsed = LrTasks.pcall(function()
            return json.decode(rawProp)
        end)
        if okDec and type(parsed) == "table" then
            lastApplied = parsed
        end
    end

    return {
        hasExistingMixer = mixerCount > 0,
        mixerCount = mixerCount,
        hasExistingPointColors = pcCount > 0,
        pointColorCount = pcCount,
        hasExistingColorGrading = hasCg,
        openedFromCleanBase = false,
        lastApplied = lastApplied,
    }, dev
end

local function saveLastAppliedState(catalog, photo, meta)
    local okEnc, encoded = LrTasks.pcall(function()
        return json.encode(meta)
    end)
    if not okEnc or type(encoded) ~= "string" then
        return
    end
    LrTasks.pcall(function()
        catalog:withPrivateWriteAccessDo(function()
            photo:setPropertyForPlugin(_PLUGIN, "lastAppliedJson", encoded)
        end)
    end)
end

local function cloneValue(v)
    if type(v) ~= "table" then
        return v
    end
    local copy = {}
    for k, val in pairs(v) do
        copy[k] = cloneValue(val)
    end
    return copy
end

local function clonePointColorRange(tbl)
    if type(tbl) ~= "table" then
        return nil
    end
    local ok = validateRangeTable(tbl, "range")
    if not ok then
        return nil
    end
    return {
        LowerNone = tbl.LowerNone,
        LowerFull = tbl.LowerFull,
        UpperFull = tbl.UpperFull,
        UpperNone = tbl.UpperNone,
    }
end

local function buildPointColorSwatchForDevController(entry)
    local swatch = {
        SrcHue = entry.SrcHue,
        SrcSat = entry.SrcSat,
        SrcLum = entry.SrcLum,
        HueShift = entry.HueShift,
        SatScale = entry.SatScale,
        LumScale = entry.LumScale,
        RangeAmount = entry.RangeAmount,
    }
    local hueRange = clonePointColorRange(entry.HueRange)
    local satRange = clonePointColorRange(entry.SatRange)
    local lumRange = clonePointColorRange(entry.LumRange)
    if hueRange then swatch.HueRange = hueRange end
    if satRange then swatch.SatRange = satRange end
    if lumRange then swatch.LumRange = lumRange end
    return swatch
end

local function buildPointColorSwatchForApplySettings(entry, fromScale0to6)
    local swatch = cloneValue(entry)
    if type(swatch) == "table" and isFiniteNumber(swatch.SrcHue) then
        swatch.SrcHue = normalizeCommittedHue(swatch.SrcHue, fromScale0to6)
    end
    return swatch
end

local function writeExistingStateFile(path, stateTbl)
    local okEnc, encoded = LrTasks.pcall(function()
        return json.encode(stateTbl)
    end)
    if not okEnc or type(encoded) ~= "string" then
        logError("Failed to encode existing state JSON: " .. tostring(encoded))
        return false
    end
    local writeOk, writeErr = writeTextFile(path, encoded)
    if not writeOk then
        logError("Failed to write existing state file (" .. tostring(path) .. "): " .. tostring(writeErr))
        return false
    end
    return true
end

local function runSinglePhotoWorkflow(catalog, photo, exePath, tempDir, trackTempFile)
    local isVideo = photo:getRawMetadata("isVideo") == true
    if isVideo then
        LrDialogs.message(
            "ColorCode",
            "ColorCode does not support video files. Select a still photo.",
            "info"
        )
        return
    end

    local suffix = makeUniqueSuffix(photo)
    local inBaseName = "cc_in_" .. suffix
    local inPath = LrPathUtils.child(tempDir, inBaseName .. ".jpg")
    local outPath = LrPathUtils.child(tempDir, "cc_out_" .. suffix .. ".json")
    local existingStatePath = LrPathUtils.child(tempDir, "cc_existing_" .. suffix .. ".json")

    trackTempFile(inPath)
    trackTempFile(outPath)
    trackTempFile(existingStatePath)
    safeDelete(outPath)
    safeDelete(existingStatePath)

    -- Detect existing Color Mixer, Point Color, or Color Grading edits so we don't
    -- silently stack another harmony pass on top of an already-graded image.
    local existingState, origDev = inspectExistingGrade(photo)
    local hasAnyExisting = existingState.hasExistingMixer
        or existingState.hasExistingPointColors
        or existingState.hasExistingColorGrading
    local openCleanBase = false

    local savedMixerRestore = nil
    local savedCgRestore = nil
    local savedPcRestore = nil
    local savedPcScale0to6 = false

    if hasAnyExisting then
        local parts = {}
        if existingState.hasExistingMixer then
            parts[#parts + 1] = string.format("Color Mixer (%d slider%s)", existingState.mixerCount, existingState.mixerCount == 1 and "" or "s")
        end
        if existingState.hasExistingPointColors then
            parts[#parts + 1] = string.format("Point Color (%d swatch%s)", existingState.pointColorCount, existingState.pointColorCount == 1 and "" or "es")
        end
        if existingState.hasExistingColorGrading then
            parts[#parts + 1] = "Color Grading"
        end
        local lastLabel = ""
        if existingState.lastApplied and existingState.lastApplied.harmony then
            lastLabel = string.format("\nLast ColorCode pass: %s (%s).", tostring(existingState.lastApplied.harmony), tostring(existingState.lastApplied.applyTarget or "point_color"))
        end
        local choice = LrDialogs.confirm(
            "Existing Color Edits Detected",
            "This photo already has " .. table.concat(parts, ", ") .. " applied." .. lastLabel .. "\n\n"
                .. "Open from an ungraded baseline so ColorCode analyzes the original colors (your current edits are restored automatically if you cancel)?",
            "Start Clean (Recommended)",
            "Cancel",
            "Stack on Current"
        )
        if choice == "cancel" then
            return
        elseif choice == "ok" then
            openCleanBase = true
            existingState.openedFromCleanBase = true
            -- Snapshot exact existing values before temporary baseline export
            if existingState.hasExistingMixer then
                savedMixerRestore = {}
                for i = 1, #COLOR_MIXER_KEYS do
                    local k = COLOR_MIXER_KEYS[i]
                    savedMixerRestore[k] = tonumber(origDev[k]) or 0
                end
            end
            if existingState.hasExistingColorGrading then
                savedCgRestore = {}
                for k in pairs(COLOR_GRADING_SPECS) do
                    if origDev[k] ~= nil then
                        savedCgRestore[k] = origDev[k]
                    end
                end
            end
            if existingState.hasExistingPointColors and type(origDev.PointColors) == "table" then
                savedPcRestore = origDev.PointColors
                savedPcScale0to6 = hasHueScale0to6(savedPcRestore)
            end
        end
    end

    local wroteExisting = writeExistingStateFile(existingStatePath, existingState)
    if not wroteExisting then
        logger:warn("Proceeding without existing-state metadata file: " .. tostring(existingStatePath))
    end

    local function clearForCleanExport()
        local zeros = {}
        if savedMixerRestore then
            for i = 1, #COLOR_MIXER_KEYS do
                zeros[COLOR_MIXER_KEYS[i]] = 0
            end
        end
        if savedCgRestore then
            for k in pairs(COLOR_GRADING_SPECS) do
                zeros[k] = 0
            end
        end
        if next(zeros) ~= nil then
            local writeStatus = catalog:withWriteAccessDo("ColorCode Clean Base", function()
                photo:applyDevelopSettings(zeros)
            end, { timeout = 10 })
            if writeStatus ~= "executed" then
                logError("withWriteAccessDo (ColorCode Clean Base) returned status: " .. tostring(writeStatus))
                error("ColorCode Clean Base catalog write status: " .. tostring(writeStatus))
            end
        end
        if savedPcRestore then
            if LrApplicationView.getCurrentModuleName() == "develop"
                and type(LrDevelopController.deletePointColorSwatch) == "function"
            then
                local delOk, delErr = LrTasks.pcall(function()
                    LrDevelopController.deletePointColorSwatch(true, nil, false)
                end)
                if not delOk then
                    logError("LrDevelopController.deletePointColorSwatch failed during clean base: " .. tostring(delErr))
                    error("deletePointColorSwatch failed: " .. tostring(delErr))
                end
                LrTasks.sleep(0.10)
            else
                local writeStatus = catalog:withWriteAccessDo("ColorCode Clean Base PC", function()
                    photo:applyDevelopSettings({ PointColors = {} })
                end, { timeout = 10 })
                if writeStatus ~= "executed" then
                    logError("withWriteAccessDo (ColorCode Clean Base PC) returned status: " .. tostring(writeStatus))
                    error("ColorCode Clean Base PC catalog write status: " .. tostring(writeStatus))
                end
            end
        end
    end

    local function restoreAfterCleanExport()
        if not openCleanBase then return end
        local restoreErrs = {}
        local restoreTbl = {}
        if savedMixerRestore then
            for k, v in pairs(savedMixerRestore) do
                restoreTbl[k] = v
            end
        end
        if savedCgRestore then
            for k, v in pairs(savedCgRestore) do
                restoreTbl[k] = v
            end
        end
        if next(restoreTbl) ~= nil then
            local writeStatus = catalog:withWriteAccessDo("ColorCode Restore Grade", function()
                photo:applyDevelopSettings(restoreTbl)
            end, { timeout = 10 })
            if writeStatus ~= "executed" then
                local msg = "ColorCode Restore Grade catalog write status: " .. tostring(writeStatus)
                logError("withWriteAccessDo (" .. msg .. ")")
                restoreErrs[#restoreErrs + 1] = msg
            end
        end
        if savedPcRestore and #savedPcRestore > 0 then
            if savedPcScale0to6
                and LrApplicationView.getCurrentModuleName() == "develop"
                and type(LrDevelopController.addPointColorSwatch) == "function"
            then
                for i = 1, #savedPcRestore do
                    local e = savedPcRestore[i]
                    local swatch = buildPointColorSwatchForDevController(e)
                    local addOk, addErr = LrTasks.pcall(function()
                        LrDevelopController.addPointColorSwatch(swatch, false)
                    end)
                    if not addOk and (swatch.HueRange or swatch.SatRange or swatch.LumRange) then
                        logger:warn(string.format(
                            "addPointColorSwatch rejected range tables while restoring swatch %d: %s; retrying without ranges.",
                            i, tostring(addErr)
                        ))
                        swatch.HueRange = nil
                        swatch.SatRange = nil
                        swatch.LumRange = nil
                        addOk, addErr = LrTasks.pcall(function()
                            LrDevelopController.addPointColorSwatch(swatch, false)
                        end)
                    end
                    if not addOk then
                        local msg = string.format("PointColor[%d] restore failed: %s", i, tostring(addErr))
                        logError(msg)
                        restoreErrs[#restoreErrs + 1] = msg
                    end
                    LrTasks.sleep(0.05)
                end
            else
                local restorePc = {}
                for i = 1, #savedPcRestore do
                    restorePc[i] = buildPointColorSwatchForApplySettings(savedPcRestore[i], savedPcScale0to6)
                end
                local writeStatus = catalog:withWriteAccessDo("ColorCode Restore PC", function()
                    photo:applyDevelopSettings({ PointColors = restorePc })
                end, { timeout = 10 })
                if writeStatus ~= "executed" then
                    local msg = "ColorCode Restore PC catalog write status: " .. tostring(writeStatus)
                    logError("withWriteAccessDo (" .. msg .. ")")
                    restoreErrs[#restoreErrs + 1] = msg
                end
            end
        end
        if #restoreErrs > 0 then
            error(table.concat(restoreErrs, "; "))
        end
    end

    if openCleanBase then
        local okClear, clearErr = LrTasks.pcall(clearForCleanExport)
        if not okClear then
            logger:warn("Failed to clear existing edits for clean export: " .. tostring(clearErr))
            local okRest, restErr = LrTasks.pcall(restoreAfterCleanExport)
            if not okRest then
                logError("Failed to restore edits after partial clean-base clear failure: " .. tostring(restErr))
                LrDialogs.message(
                    "ColorCode",
                    "Could not finish clearing existing edits and failed to automatically restore them.\n\nPlease check Undo/History in Lightroom and inspect ColorCode.log.\n\nDetails: " .. tostring(restErr),
                    "warning"
                )
            end
            openCleanBase = false
            existingState.openedFromCleanBase = false
            wroteExisting = writeExistingStateFile(existingStatePath, existingState)
            if not wroteExisting then
                safeDelete(existingStatePath)
            end
        end
    end

    logDebug("Exporting preview JPEG to: " .. inPath)
    local exportSettings = {
        LR_format = "JPEG",
        LR_jpeg_quality = 0.92,
        LR_export_colorSpace = "sRGB",
        -- Export full original resolution so zooming inside ColorCode stays sharp.
        -- Analysis still downsamples to 256px locally; WebGL2 safely guards MAX_TEXTURE_SIZE.
        LR_size_doConstrain = false,
        LR_export_destinationType = "specificFolder",
        LR_export_destinationPathPrefix = tempDir,
        LR_export_useSubfolder = false,
        LR_renamingTokensOn = true,
        LR_tokens = inBaseName,
        LR_collisionHandling = "overwrite",
        LR_metadata_keywordOptions = "lightroomHierarchical",
        LR_includeVideoFiles = false,
        LR_outputSharpeningOn = false,
    }

    local exportSession = LrExportSession({
        photosToExport = { photo },
        exportSettings = exportSettings,
    })

    local sawRendition = false
    local renderedPath = nil
    local exportError = nil

    for _, rendition in exportSession:renditions() do
        sawRendition = true
        local success, pathOrMessage = rendition:waitForRender()
        if success then
            renderedPath = pathOrMessage
            trackTempFile(renderedPath)
        else
            exportError = pathOrMessage or "Unknown export error"
        end
    end

    if openCleanBase then
        local okRest, restErr = LrTasks.pcall(restoreAfterCleanExport)
        if not okRest then
            logger:warn("Failed to restore edits after clean export: " .. tostring(restErr))
        end
    end

    if not sawRendition then
        logError("LrExportSession produced no renditions for the selected photo.")
        LrDialogs.message(
            "ColorCode",
            "Cannot export a preview for this photo. Make sure the file is online and supported.",
            "warning"
        )
        return
    end

    if not renderedPath or exportError then
        logError("Preview export failed: " .. tostring(exportError))
        LrDialogs.message(
            "ColorCode",
            "Cannot export preview JPEG.\n\n"
                .. "The original file may be offline or missing.\n"
                .. "Details: " .. tostring(exportError),
            "warning"
        )
        return
    end

    if LrFileUtils.exists(renderedPath) ~= "file" then
        logError("Export reported success but file is missing: " .. tostring(renderedPath))
        LrDialogs.message(
            "ColorCode",
            "Preview export did not create a readable image file.",
            "warning"
        )
        return
    end

    inPath = renderedPath
    logDebug("Preview exported successfully: " .. inPath)

    local cmd, cmdErr = buildCommand(exePath, inPath, outPath, wroteExisting and existingStatePath or nil)
    if not cmd then
        logError("Refusing to launch ColorCode: " .. tostring(cmdErr))
        LrDialogs.message(
            "ColorCode",
            "Cannot launch ColorCode because a path is invalid or contains unsupported characters.\n\nDetails: " .. tostring(cmdErr),
            "warning"
        )
        return
    end
    logDebug("Executing: " .. cmd)

    local exitStatus = LrTasks.execute(cmd)
    logDebug("Process exited with status: " .. tostring(exitStatus))

    local result = readAndDecodeOutput(outPath, cmd, exitStatus)
    if not result then
        return
    end

    local applyTarget = (result.applyTarget == "color_mixer") and "color_mixer" or "point_color"
    local applyMode = (result.applyMode == "replace") and "replace" or "append"
    local validColorGrading = nil
    if type(result.colorGrading) == "table" then
        local cg, cgErr = validateColorGrading(result.colorGrading)
        if cg then
            validColorGrading = cg
        elseif cgErr ~= "empty" then
            logError("Invalid Color Grading payload: " .. tostring(cgErr))
        end
    end

    if applyTarget == "color_mixer" then
        local validMixer, mixerErr = validateColorMixer(result.colorMixer)
        if not validMixer then
            if mixerErr == "empty" then
                if validColorGrading then
                    local cgRes = applyColorGradingToPhoto(catalog, photo, validColorGrading, nil)
                    if not cgRes.ok then
                        LrDialogs.message("ColorCode", cgRes.message, "warning")
                    end
                    return
                end
                logDebug("applied == true but no non-zero Color Mixer values returned; leaving History untouched.")
                return
            end
            logError("Invalid Color Mixer payload: " .. tostring(mixerErr))
            LrDialogs.message(
                "ColorCode",
                "ColorCode returned invalid Color Mixer data. No changes applied.",
                "warning"
            )
            return
        end
        logger:info(string.format(
            "ColorCode apply: harmony=%s, target=color_mixer, mode=%s, strength=%.2f, colorGrading=%s",
            tostring(result.harmony),
            applyMode,
            tonumber(result.strength) or -1,
            validColorGrading and "yes" or "no"
        ))
        local res = applyColorMixerToPhoto(catalog, photo, validMixer, applyMode, nil)
        if not res.ok then
            LrDialogs.message("ColorCode", res.message, "warning")
            return
        end
        if validColorGrading then
            local cgRes = applyColorGradingToPhoto(catalog, photo, validColorGrading, nil)
            if not cgRes.ok then
                LrDialogs.message("ColorCode", cgRes.message, "warning")
            end
        end
        saveLastAppliedState(catalog, photo, {
            harmony = result.harmony,
            applyTarget = "color_mixer",
            strength = tonumber(result.strength) or 1,
            hasColorGrading = validColorGrading ~= nil,
            timestamp = os.time(),
        })
        return
    end

    -- Prefer native Lightroom Classic Lua SDK table entries (`pointColorTables`),
    -- verified live against DSC_0011.NEF. Fall back to `pointColors` strings only
    -- if a legacy payload omits `pointColorTables`.
    local useTables = type(result.pointColorTables) == "table"
    local validPointColors, validationErr
    if useTables then
        validPointColors, validationErr = validatePointColorTables(result.pointColorTables)
    else
        validPointColors, validationErr = validatePointColors(result.pointColors)
    end
    if not validPointColors then
        if validationErr == "empty" then
            if validColorGrading then
                local cgRes = applyColorGradingToPhoto(catalog, photo, validColorGrading, nil)
                if not cgRes.ok then
                    LrDialogs.message("ColorCode", cgRes.message, "warning")
                end
                return
            end
            logDebug("applied == true but no Point Color entries returned; leaving History untouched.")
            return
        end
        logError("Invalid Point Color payload: " .. tostring(validationErr))
        LrDialogs.message(
            "ColorCode",
            "ColorCode returned invalid Point Color data. No changes applied.",
            "warning"
        )
        return
    end

    logger:info(string.format(
        "ColorCode apply: harmony=%s, target=point_color, mode=%s, strength=%.2f, incoming=%d (%s)",
        tostring(result.harmony),
        applyMode,
        tonumber(result.strength) or -1,
        #validPointColors,
        useTables and "pointColorTables" or "pointColors"
    ))
    if useTables then
        logIncomingPointColors(validPointColors)
    end

    local res = applyPointColorsToPhoto(catalog, photo, validPointColors, useTables, applyMode, nil)
    if not res.ok then
        LrDialogs.message("ColorCode", res.message, "warning")
        return
    end

    if validColorGrading then
        local cgRes = applyColorGradingToPhoto(catalog, photo, validColorGrading, nil)
        if not cgRes.ok then
            LrDialogs.message("ColorCode", cgRes.message, "warning")
        end
    end

    saveLastAppliedState(catalog, photo, {
        harmony = result.harmony,
        applyTarget = "point_color",
        strength = tonumber(result.strength) or 1,
        hasColorGrading = validColorGrading ~= nil,
        timestamp = os.time(),
    })

    if res.afterCount < res.expectedTotal and res.hasUnexplainedDrop then
        if res.canInspect then
            LrDialogs.message(
                "ColorCode",
                string.format(
                    "Sent %d swatch(es). Lightroom kept %d of %d (dropped: %s; merged: %d; matched existing: %d).\n\nCheck ColorCode.log for details.",
                    res.sentCount, res.afterCount, res.expectedTotal, res.droppedText, res.mergedCount, res.preExistingCovered
                ),
                "info"
            )
        else
            LrDialogs.message(
                "ColorCode",
                string.format(
                    "Sent %d swatch(es). Lightroom kept %d of %d.\n\nCheck ColorCode.log for details.",
                    res.sentCount, res.afterCount, res.expectedTotal
                ),
                "info"
            )
        end
    end
end

local function runBatchWorkflow(context, catalog, targetPhotos, firstPhoto, exePath, tempDir, trackTempFile)
    local validPhotos = {}
    local skippedVideos = 0

    for i = 1, #targetPhotos do
        local p = targetPhotos[i]
        local okMeta, isVideo = LrTasks.pcall(function()
            return p:getRawMetadata("isVideo") == true
        end)
        if okMeta and isVideo then
            skippedVideos = skippedVideos + 1
            logger:info("Skipping video in batch selection: " .. getPhotoLabel(p, tostring(i)))
        else
            validPhotos[#validPhotos + 1] = p
        end
    end

    if #validPhotos == 0 then
        LrDialogs.message(
            "ColorCode",
            "ColorCode does not support video files. Select one or more still photos.",
            "info"
        )
        return
    end

    local suffix = makeUniqueSuffix(validPhotos[1])
    local manifestPath = LrPathUtils.child(tempDir, "cc_batch_manifest_" .. suffix .. ".json")
    local outPath = LrPathUtils.child(tempDir, "cc_batch_out_" .. suffix .. ".json")
    trackTempFile(manifestPath)
    trackTempFile(outPath)
    safeDelete(outPath)

    local manifestItems = {}
    local photosById = {}
    local labelsById = {}
    local skippedExport = 0

    local exportProgress = LrProgressScope({
        title = string.format("ColorCode: Preparing %d photos...", #validPhotos),
        functionContext = context,
    })

    for i = 1, #validPhotos do
        if exportProgress:isCanceled() then
            exportProgress:done()
            logger:info("Batch export canceled by user.")
            return
        end

        local photo = validPhotos[i]
        local id = tostring(photo.localIdentifier)
        local label = getPhotoLabel(photo, "Photo " .. i)
        exportProgress:setCaption(label)
        exportProgress:setPortionComplete(i - 1, #validPhotos)

        local inBaseName = string.format("cc_batch_in_%s_%d", suffix, i)
        local expectedPath = LrPathUtils.child(tempDir, inBaseName .. ".jpg")
        trackTempFile(expectedPath)

        local exportSettings = {
            LR_format = "JPEG",
            LR_jpeg_quality = 0.85,
            LR_export_colorSpace = "sRGB",
            LR_size_doConstrain = true,
            LR_size_resizeType = "longEdge",
            LR_size_maxWidth = 512,
            LR_size_maxHeight = 512,
            LR_size_doNotEnlarge = true,
            LR_export_destinationType = "specificFolder",
            LR_export_destinationPathPrefix = tempDir,
            LR_export_useSubfolder = false,
            LR_renamingTokensOn = true,
            LR_tokens = inBaseName,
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
        local exportError = nil
        for _, rendition in exportSession:renditions() do
            local success, pathOrMessage = rendition:waitForRender()
            if success then
                renderedPath = pathOrMessage
                trackTempFile(renderedPath)
            else
                exportError = pathOrMessage or "Unknown export error"
            end
        end

        if renderedPath and not exportError and LrFileUtils.exists(renderedPath) == "file" then
            manifestItems[#manifestItems + 1] = {
                id = id,
                label = label,
                path = renderedPath,
            }
            photosById[id] = photo
            labelsById[id] = label
            logDebug(string.format("Batch exported [%d/%d] %s -> %s", i, #validPhotos, label, renderedPath))
        else
            skippedExport = skippedExport + 1
            logError(string.format(
                "Batch export failed for %s: %s",
                label,
                tostring(exportError or "missing rendered file")
            ))
        end

        exportProgress:setPortionComplete(i, #validPhotos)
    end
    exportProgress:done()

    if #manifestItems == 0 then
        LrDialogs.message(
            "ColorCode",
            "Cannot export previews for the selected photos. Make sure the files are online and supported.",
            "warning"
        )
        return
    end

    local manifestPayload = {
        version = 1,
        items = manifestItems,
    }
    local encodeOk, manifestJson = pcall(json.encode, manifestPayload)
    if not encodeOk or type(manifestJson) ~= "string" then
        logError("Failed to encode batch manifest JSON: " .. tostring(manifestJson))
        LrDialogs.message(
            "ColorCode",
            "Cannot create the batch manifest file for ColorCode.",
            "warning"
        )
        return
    end

    local writeOk, writeErr = writeTextFile(manifestPath, manifestJson)
    if not writeOk then
        logError("Failed to write batch manifest file (" .. manifestPath .. "): " .. tostring(writeErr))
        LrDialogs.message(
            "ColorCode",
            "Cannot write the batch manifest file.\n\nDetails: " .. tostring(writeErr),
            "warning"
        )
        return
    end

    local cmd, cmdErr = buildBatchCommand(exePath, manifestPath, outPath)
    if not cmd then
        logError("Refusing to launch ColorCode batch: " .. tostring(cmdErr))
        LrDialogs.message(
            "ColorCode",
            "Cannot launch ColorCode batch mode because a path is invalid or contains unsupported characters.\n\nDetails: " .. tostring(cmdErr),
            "warning"
        )
        return
    end
    logDebug("Executing batch: " .. cmd)

    local exitStatus = LrTasks.execute(cmd)
    logDebug("Batch process exited with status: " .. tostring(exitStatus))

    local result = readAndDecodeOutput(outPath, cmd, exitStatus)
    if not result then
        return
    end

    if type(result.items) ~= "table" then
        logError("Batch output JSON is missing items array.")
        LrDialogs.message(
            "ColorCode",
            "ColorCode returned invalid batch data. No changes applied.",
            "warning"
        )
        return
    end

    local applyTarget = (result.applyTarget == "color_mixer") and "color_mixer" or "point_color"
    local applyMode = (result.applyMode == "replace") and "replace" or "append"
    local totalItems = #result.items
    logger:info(string.format(
        "ColorCode batch apply: target=%s, mode=%s, strength=%.2f, payloadItems=%d, manifestItems=%d, skippedVideos=%d, skippedExport=%d",
        applyTarget,
        applyMode,
        tonumber(result.strength) or -1,
        totalItems,
        #manifestItems,
        skippedVideos,
        skippedExport
    ))

    local applicableCount = 0
    for i = 1, totalItems do
        local entry = result.items[i]
        if type(entry) == "table" and entry.applied == true then
            local hasCg = false
            if type(entry.colorGrading) == "table" then
                local cg = validateColorGrading(entry.colorGrading)
                hasCg = cg ~= nil
            end
            if applyTarget == "color_mixer" then
                if type(entry.colorMixer) == "table" or hasCg then
                    applicableCount = applicableCount + 1
                end
            elseif (type(entry.pointColorTables) == "table" and #entry.pointColorTables > 0) or hasCg then
                applicableCount = applicableCount + 1
            end
        end
    end
    if applicableCount == 0 then
        logger:info(string.format(
            "Batch apply skipped: no photos had applicable %s entries (payloadItems=%d, manifestItems=%d).",
            applyTarget,
            totalItems,
            #manifestItems
        ))
        return
    end

    if applyTarget == "point_color" then
        local wasInDevelop = LrApplicationView.getCurrentModuleName() == "develop"
        LrApplicationView.showModule("develop")
        if not wasInDevelop then
            LrTasks.sleep(0.25)
        end
    end

    local updatedCount = 0
    local skippedPayload = 0
    local totalMerged = 0
    local dropIssues = {}
    local errorIssues = {}
    local canceled = false

    local applyProgress = LrProgressScope({
        title = string.format("ColorCode: Applying to %d photos...", totalItems),
        functionContext = context,
    })

    for i = 1, totalItems do
        if applyProgress:isCanceled() then
            canceled = true
            logger:info(string.format("Batch apply canceled by user at item %d of %d.", i, totalItems))
            break
        end

        local entry = result.items[i]
        if type(entry) ~= "table" or entry.id == nil then
            errorIssues[#errorIssues + 1] = string.format("Item #%d: malformed entry", i)
            logError(string.format("Batch item[%d] is malformed.", i))
        else
            local id = tostring(entry.id)
            local photo = photosById[id]
            local label = labelsById[id] or id
            applyProgress:setCaption(label)
            applyProgress:setPortionComplete(i - 1, totalItems)

            local entryCg = nil
            if type(entry.colorGrading) == "table" then
                local cg, cgErr = validateColorGrading(entry.colorGrading)
                if cg then
                    entryCg = cg
                elseif cgErr ~= "empty" then
                    logError(string.format("Invalid colorGrading for %s: %s", label, tostring(cgErr)))
                end
            end

            if not photo then
                skippedPayload = skippedPayload + 1
                logger:warn("Batch output referenced unknown photo id: " .. id)
            elseif entry.applied ~= true then
                skippedPayload = skippedPayload + 1
                logDebug("Batch skipped photo (applied ~= true): " .. label)
            elseif applyTarget == "color_mixer" then
                if type(entry.colorMixer) ~= "table" and entryCg then
                    local cgRes = applyColorGradingToPhoto(catalog, photo, entryCg, label)
                    if not cgRes.ok then
                        errorIssues[#errorIssues + 1] = label .. ": " .. tostring(cgRes.reason)
                    else
                        updatedCount = updatedCount + 1
                    end
                else
                    local validMixer, mixerErr = validateColorMixer(entry.colorMixer)
                    if not validMixer then
                        if mixerErr == "empty" then
                            if entryCg then
                                local cgRes = applyColorGradingToPhoto(catalog, photo, entryCg, label)
                                if not cgRes.ok then
                                    errorIssues[#errorIssues + 1] = label .. ": " .. tostring(cgRes.reason)
                                else
                                    updatedCount = updatedCount + 1
                                end
                            else
                                skippedPayload = skippedPayload + 1
                                logDebug("Batch skipped photo (empty colorMixer): " .. label)
                            end
                        else
                            errorIssues[#errorIssues + 1] = label .. ": " .. tostring(mixerErr)
                            logError(string.format("Invalid colorMixer for %s: %s", label, tostring(mixerErr)))
                        end
                    else
                        local res = applyColorMixerToPhoto(catalog, photo, validMixer, applyMode, label)
                        if not res.ok then
                            errorIssues[#errorIssues + 1] = label .. ": " .. tostring(res.reason)
                        else
                            if entryCg then
                                local cgRes = applyColorGradingToPhoto(catalog, photo, entryCg, label)
                                if not cgRes.ok then
                                    errorIssues[#errorIssues + 1] = label .. ": " .. tostring(cgRes.reason)
                                end
                            end
                            updatedCount = updatedCount + 1
                        end
                    end
                end
            elseif type(entry.pointColorTables) ~= "table" then
                if entryCg then
                    local cgRes = applyColorGradingToPhoto(catalog, photo, entryCg, label)
                    if not cgRes.ok then
                        errorIssues[#errorIssues + 1] = label .. ": " .. tostring(cgRes.reason)
                    else
                        updatedCount = updatedCount + 1
                    end
                else
                    errorIssues[#errorIssues + 1] = label .. ": missing pointColorTables"
                    logError("Batch item missing pointColorTables for " .. label)
                end
            else
                local validPointColors, validationErr = validatePointColorTables(entry.pointColorTables)
                if not validPointColors then
                    if validationErr == "empty" then
                        if entryCg then
                            local cgRes = applyColorGradingToPhoto(catalog, photo, entryCg, label)
                            if not cgRes.ok then
                                errorIssues[#errorIssues + 1] = label .. ": " .. tostring(cgRes.reason)
                            else
                                updatedCount = updatedCount + 1
                            end
                        else
                            skippedPayload = skippedPayload + 1
                            logDebug("Batch skipped photo (empty pointColorTables): " .. label)
                        end
                    else
                        errorIssues[#errorIssues + 1] = label .. ": " .. tostring(validationErr)
                        logError(string.format("Invalid pointColorTables for %s: %s", label, tostring(validationErr)))
                    end
                else
                    logger:info(string.format(
                        "Batch apply [%d/%d] %s (matchPct=%s, swatches=%d)",
                        i, totalItems, label, tostring(entry.matchPct), #validPointColors
                    ))
                    logIncomingPointColors(validPointColors)

                    local selOk, selErr = LrTasks.pcall(function()
                        catalog:setSelectedPhotos(photo, {})
                    end)
                    if not selOk then
                        errorIssues[#errorIssues + 1] = label .. ": selection failed"
                        logError(string.format("Failed to select photo %s: %s", label, tostring(selErr)))
                    else
                        LrTasks.sleep(0.15)
                        local res = applyPointColorsToPhoto(catalog, photo, validPointColors, true, applyMode, label)
                        if not res.ok then
                            errorIssues[#errorIssues + 1] = label .. ": " .. tostring(res.reason)
                        else
                            if entryCg then
                                local cgRes = applyColorGradingToPhoto(catalog, photo, entryCg, label)
                                if not cgRes.ok then
                                    errorIssues[#errorIssues + 1] = label .. ": " .. tostring(cgRes.reason)
                                end
                            end
                            updatedCount = updatedCount + 1
                            totalMerged = totalMerged + res.mergedCount
                            if res.afterCount < res.expectedTotal and res.hasUnexplainedDrop then
                                dropIssues[#dropIssues + 1] = string.format(
                                    "%s (kept %d/%d)",
                                    label, res.afterCount, res.expectedTotal
                                )
                            end
                        end
                    end
                end
            end
        end

        applyProgress:setPortionComplete(i, totalItems)
    end
    applyProgress:done()

    -- Restore original multi-photo selection
    local restoreActive = firstPhoto or targetPhotos[1]
    if restoreActive then
        local restoreOk, restoreErr = LrTasks.pcall(function()
            catalog:setSelectedPhotos(restoreActive, targetPhotos)
        end)
        if not restoreOk then
            logError("Failed to restore original batch selection: " .. tostring(restoreErr))
        end
    end

    local totalSkipped = skippedVideos + skippedExport + skippedPayload
    logger:info(string.format(
        "Batch apply complete: updated %d of %d photos, skipped %d, merged %d near-duplicates.%s",
        updatedCount,
        #manifestItems,
        totalSkipped,
        totalMerged,
        canceled and " (canceled early)" or ""
    ))

    if #dropIssues > 0 or #errorIssues > 0 then
        local lines = {
            string.format(
                "Updated %d of %d photos (skipped %d, merged %d near-duplicates).",
                updatedCount, #manifestItems, totalSkipped, totalMerged
            ),
        }
        if #dropIssues > 0 then
            lines[#lines + 1] = "Dropped swatches: " .. table.concat(dropIssues, ", ")
        end
        if #errorIssues > 0 then
            lines[#lines + 1] = "Errors: " .. table.concat(errorIssues, ", ")
        end
        lines[#lines + 1] = "Please check ColorCode.log for details."
        LrDialogs.message("ColorCode", table.concat(lines, "\n\n"), "info")
    end
end

local function runWorkflow(context)
    local tempFiles = {}
    local function trackTempFile(path)
        if path and path ~= "" then
            tempFiles[path] = true
        end
    end

    -- Guaranteed cleanup on ALL exit paths (apply, cancel, error, unexpected throw).
    context:addCleanupHandler(function(success, errorMessage)
        if not success and errorMessage then
            logError("RunColorCode exited with error: " .. tostring(errorMessage))
        end
        for path in pairs(tempFiles) do
            safeDelete(path)
        end
    end)

    -- 1. Validate selection
    local catalog = LrApplication.activeCatalog()
    if not catalog then
        LrDialogs.message("ColorCode", "Select a photo first.", "info")
        return
    end
    local targetPhotos = catalog:getTargetPhotos() or {}
    local firstPhoto = catalog:getTargetPhoto()
    if #targetPhotos == 0 and firstPhoto then
        targetPhotos = { firstPhoto }
    end
    if #targetPhotos == 0 then
        LrDialogs.message("ColorCode", "Select a photo first.", "info")
        return
    end

    -- 2. Validate configured executable path
    local prefs = getPrefs()
    local exePath = normalizePath(prefs and prefs.exePath)
    if exePath == "" then
        LrDialogs.message(
            "ColorCode",
            "ColorCode executable path is not set.\n\nSet it in File -> Plug-in Manager -> ColorCode.",
            "info"
        )
        return
    end

    if LrFileUtils.exists(exePath) ~= "file" then
        logError("Configured ColorCode executable does not exist: " .. exePath)
        LrDialogs.message(
            "ColorCode",
            "The configured ColorCode executable could not be found:\n"
                .. exePath
                .. "\n\nPlease update the path in File -> Plug-in Manager -> ColorCode.",
            "warning"
        )
        return
    end

    -- 3. Resolve temp directory
    local tempDir = LrPathUtils.getStandardFilePath("temp")
    if not tempDir or tempDir == "" then
        logError("Unable to resolve OS temp directory via LrPathUtils.getStandardFilePath('temp').")
        LrDialogs.message(
            "ColorCode",
            "Cannot find the system temp folder.",
            "critical"
        )
        return
    end

    -- 4. Route: Series Batch mode when 2+ photos are selected, else single-photo flow
    if #targetPhotos >= 2 then
        runBatchWorkflow(context, catalog, targetPhotos, firstPhoto, exePath, tempDir, trackTempFile)
    else
        runSinglePhotoWorkflow(catalog, targetPhotos[1], exePath, tempDir, trackTempFile)
    end
end

LrTasks.startAsyncTask(function()
    local ok, err = LrFunctionContext.pcallWithContext("RunColorCode", runWorkflow)
    if not ok then
        logError("Unhandled error in RunColorCode: " .. tostring(err))
        LrDialogs.message(
            "ColorCode",
            "ColorCode stopped with an error.\n\nCheck ColorCode.log for details.",
            "critical"
        )
    end
end)
