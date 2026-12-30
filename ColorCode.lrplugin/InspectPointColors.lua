--
-- InspectPointColors.lua
-- Phase 0 diagnostic utility for verifying Lightroom Classic's exact
-- PointColors Develop setting layout and value ranges.
--

local LrApplication = import 'LrApplication'
local LrDialogs = import 'LrDialogs'
local LrLogger = import 'LrLogger'
local LrPathUtils = import 'LrPathUtils'
local LrTasks = import 'LrTasks'

local logger = LrLogger('ColorCodeInspect')
logger:enable('logfile')

local function trim(s)
    return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

local function splitCsv(str)
    local tokens = {}
    local startIdx = 1
    local len = #str

    while true do
        local commaIdx = string.find(str, ",", startIdx, true)
        if not commaIdx then
            tokens[#tokens + 1] = trim(string.sub(str, startIdx, len))
            break
        end
        tokens[#tokens + 1] = trim(string.sub(str, startIdx, commaIdx - 1))
        startIdx = commaIdx + 1
    end

    return tokens
end

local function dumpTable(tbl, indent, seen, maxDepth, depth)
    indent = indent or "  "
    seen = seen or {}
    maxDepth = maxDepth or 6
    depth = depth or 0

    if seen[tbl] then
        logger:info(indent .. "<cycle>")
        return
    end
    if depth >= maxDepth then
        logger:info(indent .. "<max depth reached>")
        return
    end
    seen[tbl] = true

    local keys = {}
    for k in pairs(tbl) do
        keys[#keys + 1] = k
    end
    table.sort(keys, function(a, b)
        if type(a) == type(b) then
            if type(a) == "number" or type(a) == "string" then
                return a < b
            end
        end
        return tostring(a) < tostring(b)
    end)

    for _, k in ipairs(keys) do
        local val = tbl[k]
        local vt = type(val)
        local keyLabel = type(k) == "string" and k or ("[" .. tostring(k) .. "]")
        if vt == "table" then
            logger:info(string.format("%s%s (table):", indent, keyLabel))
            dumpTable(val, indent .. "  ", seen, maxDepth, depth + 1)
        elseif vt == "number" then
            logger:info(string.format("%s%s (number) = %.8f", indent, keyLabel, val))
        else
            logger:info(string.format("%s%s (%s) = %s", indent, keyLabel, vt, tostring(val)))
        end
    end
end

local function getLogFileHint()
    local docs = LrPathUtils.getStandardFilePath('documents')
    if docs and docs ~= "" then
        local logDir = LrPathUtils.child(docs, "LrClassicLogs")
        return LrPathUtils.child(logDir, "ColorCodeInspect.log")
    end
    if WIN_ENV then
        return "Documents\\LrClassicLogs\\ColorCodeInspect.log"
    end
    return "~/Documents/LrClassicLogs/ColorCodeInspect.log"
end

LrTasks.startAsyncTask(function()
    local catalog = LrApplication.activeCatalog()
    local photo = catalog and catalog:getTargetPhoto()

    if not photo then
        logger:warn("InspectPointColors invoked with no target photo selected.")
        LrDialogs.message(
            "ColorCode: Inspect PointColors",
            "Select a photo first.",
            "info"
        )
        return
    end

    local fileName = photo:getFormattedMetadata("fileName") or "<unknown>"
    local localId = tostring(photo.localIdentifier or "<unknown>")
    local fileFormat = tostring(photo:getRawMetadata("fileFormat") or "<unknown>")
    local isVideo = photo:getRawMetadata("isVideo") == true

    logger:info("========================================")
    logger:info(string.format("Inspecting photo: %s (localId=%s, format=%s, isVideo=%s)",
        tostring(fileName), localId, fileFormat, tostring(isVideo)))

    local settings = photo:getDevelopSettings()
    if type(settings) ~= "table" then
        logger:warn("photo:getDevelopSettings() returned " .. type(settings))
        LrDialogs.message(
            "ColorCode: Inspect PointColors",
            "Could not read Develop settings for this photo.\n\nLog: " .. getLogFileHint(),
            "warning"
        )
        return
    end

    local pc = settings.PointColors
    local count = 0

    if type(pc) == "table" and #pc > 0 then
        count = #pc
        logger:info(string.format("PointColors count: %d (type=table)", count))

        for i, v in ipairs(pc) do
            local valType = type(v)
            local raw = tostring(v)
            logger:info(string.format("PointColors[%d] (type=%s) = %s", i, valType, raw))

            if valType == "string" then
                local tokens = splitCsv(v)
                logger:info(string.format("  Token breakdown (%d tokens):", #tokens))
                for tIdx, token in ipairs(tokens) do
                    logger:info(string.format("    [%d] = %s", tIdx, token))
                end
                if #tokens ~= 19 then
                    logger:warn(string.format(
                        "  Expected 19 tokens per swatch, found %d.", #tokens))
                end
            elseif valType == "table" then
                logger:info("  Table breakdown:")
                dumpTable(v, "    ", {}, 6, 0)
            end
        end
    else
        logger:info(string.format("PointColors is nil / empty (type=%s, len=%s)",
            type(pc), type(pc) == "table" and tostring(#pc) or "n/a"))
    end

    -- Also check any related Point/ColorVariance keys in Develop settings
    local extraKeys = {}
    for k in pairs(settings) do
        local ks = tostring(k)
        if string.find(ks, "PointColor", 1, true) or string.find(ks, "ColorVariance", 1, true) then
            if ks ~= "PointColors" then
                extraKeys[#extraKeys + 1] = ks
            end
        end
    end
    table.sort(extraKeys)
    for _, ks in ipairs(extraKeys) do
        local v = settings[ks]
        if type(v) == "table" then
            logger:info(string.format("Extra key %s (table):", ks))
            dumpTable(v, "  ", {}, 4, 0)
        else
            logger:info(string.format("Extra key %s (%s) = %s", ks, type(v), tostring(v)))
        end
    end

    -- Optionally inspect ColorVariance if present in Develop settings
    local varianceSummary = "not present"
    if settings.ColorVariance ~= nil then
        varianceSummary = string.format("type=%s, value=%s",
            type(settings.ColorVariance), tostring(settings.ColorVariance))
        logger:info("ColorVariance: " .. varianceSummary)
    else
        logger:info("ColorVariance: nil (not present)")
    end

    logger:info("========================================")

    local logHint = getLogFileHint()
    local message
    if count > 0 then
        message = string.format(
            "Photo: %s\nPointColors swatch count: %d\nColorVariance: %s\n\nDetailed breakdown written to:\n%s",
            tostring(fileName),
            count,
            varianceSummary,
            logHint
        )
    else
        message = string.format(
            "Photo: %s\nPointColors: nil / empty (0 swatches)\nColorVariance: %s\n\nAdd a Point Color swatch in Develop -> Color Mixer -> Point Color and run this again.\n\nLog file:\n%s",
            tostring(fileName),
            varianceSummary,
            logHint
        )
    end

    LrDialogs.message("ColorCode: Inspect PointColors", message, "info")
end)
