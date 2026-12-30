local LrColor = import 'LrColor'
local LrDialogs = import 'LrDialogs'
local LrFileUtils = import 'LrFileUtils'
local LrPathUtils = import 'LrPathUtils'
local LrPrefs = import 'LrPrefs'
local LrView = import 'LrView'

local prefs = LrPrefs.prefsForPlugin()

local function trim(s)
    if type(s) ~= "string" then
        return ""
    end
    return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

local function normalizePath(p)
    local cleaned = trim(p)
    if #cleaned >= 2 then
        local first = string.sub(cleaned, 1, 1)
        local last = string.sub(cleaned, -1)
        if (first == '"' and last == '"') or (first == "'" and last == "'") then
            cleaned = trim(string.sub(cleaned, 2, -2))
        end
    end
    return cleaned
end

local function computeExeStatus(path)
    local normalized = normalizePath(path)
    if normalized == "" then
        return "Not set. Click Browse... to select the ColorCode executable.", LrColor(0.65, 0.65, 0.65)
    end
    if LrFileUtils.exists(normalized) == "file" then
        return "Ready: file found.", LrColor(0.25, 0.72, 0.35)
    end
    return "File not found. Check the path to the ColorCode executable.", LrColor(0.85, 0.32, 0.30)
end

local function updateStatus(propertyTable)
    local text, color = computeExeStatus(propertyTable.exePath)
    propertyTable.exeStatusText = text
    propertyTable.exeStatusColor = color
end

local function syncPropertyTable(propertyTable)
    if propertyTable._ccInitialized then
        return
    end
    propertyTable._ccInitialized = true

    propertyTable.exePath = prefs.exePath or ""
    if prefs.enableDebugLog == nil then
        propertyTable.enableDebugLog = false
    else
        propertyTable.enableDebugLog = prefs.enableDebugLog and true or false
    end

    updateStatus(propertyTable)

    propertyTable:addObserver("exePath", function(properties, key, newValue)
        local cleaned = normalizePath(newValue)
        prefs.exePath = cleaned
        updateStatus(properties)
    end)

    propertyTable:addObserver("enableDebugLog", function(_, _, newValue)
        prefs.enableDebugLog = newValue and true or false
    end)
end

local function getInitialDirectory(currentPath)
    local cleaned = normalizePath(currentPath)
    if cleaned == "" then
        return nil
    end
    local parent = LrPathUtils.parent(cleaned)
    if parent and LrFileUtils.exists(parent) == "directory" then
        return parent
    end
    return nil
end

local function browseForExecutable(propertyTable)
    local openArgs = {
        title = WIN_ENV and "Select colorcode.exe" or "Select ColorCode executable",
        canChooseFiles = true,
        canChooseDirectories = false,
        allowsMultipleSelection = false,
        initialDirectory = getInitialDirectory(propertyTable.exePath),
    }

    if WIN_ENV then
        openArgs.fileTypes = { "exe" }
    end

    local files = LrDialogs.runOpenPanel(openArgs)
    if files and files[1] then
        local selected = normalizePath(files[1])
        propertyTable.exePath = selected
        prefs.exePath = selected
        updateStatus(propertyTable)
    end
end

local PluginInfoProvider = {}

function PluginInfoProvider.startDialog(propertyTable)
    syncPropertyTable(propertyTable)
end

function PluginInfoProvider.endDialog(propertyTable)
    if propertyTable then
        prefs.exePath = normalizePath(propertyTable.exePath)
        prefs.enableDebugLog = propertyTable.enableDebugLog and true or false
    end
end

function PluginInfoProvider.sectionsForTopOfDialog(f, propertyTable)
    f = f or LrView.osFactory()
    local bind = LrView.bind

    syncPropertyTable(propertyTable)

    local logDirHint
    if WIN_ENV then
        logDirHint = "Documents\\LrClassicLogs\\ColorCode.log"
    else
        logDirHint = "~/Documents/LrClassicLogs/ColorCode.log"
    end

    local binaryHint
    if WIN_ENV then
        binaryHint = "Path to colorcode.exe (built by the ColorCode desktop app)."
    else
        binaryHint = "Path to the ColorCode binary (e.g. ColorCode.app/Contents/MacOS/colorcode)."
    end

    return {
        {
            title = "ColorCode Settings",
            bind_to_object = propertyTable,

            f:column {
                spacing = f:control_spacing(),
                fill_horizontal = 1,

                f:static_text {
                    title = binaryHint,
                    fill_horizontal = 1,
                },

                f:row {
                    spacing = f:control_spacing(),
                    fill_horizontal = 1,

                    f:edit_field {
                        value = bind "exePath",
                        fill_horizontal = 1,
                        width_in_chars = 48,
                        immediate = true,
                        truncation = "middle",
                    },

                    f:push_button {
                        title = "Browse...",
                        action = function()
                            browseForExecutable(propertyTable)
                        end,
                    },
                },

                f:row {
                    spacing = f:label_spacing(),
                    fill_horizontal = 1,

                    f:static_text {
                        title = "Status:",
                        font = "<system/small/bold>",
                    },

                    f:static_text {
                        title = bind "exeStatusText",
                        text_color = bind "exeStatusColor",
                        font = "<system/small>",
                        fill_horizontal = 1,
                    },
                },

                f:separator {
                    fill_horizontal = 1,
                },

                f:checkbox {
                    title = "Enable debug logging (" .. logDirHint .. ")",
                    value = bind "enableDebugLog",
                },

                f:separator {
                    fill_horizontal = 1,
                },

                f:static_text {
                    title = "Usage",
                    font = "<system/small/bold>",
                },

                f:static_text {
                    title = "1. Select a still photo in Library or Develop.\n"
                        .. "2. Click File -> Plug-in Extras -> ColorCode...\n"
                        .. "3. Select a harmony, set strength or pins, and click Apply to write Point Color shifts (Undo works).\n\n"
                        .. "Diagnostic: Click File -> Plug-in Extras -> ColorCode: Inspect PointColors to save raw PointColors data to ColorCodeInspect.log.",
                    fill_horizontal = 1,
                    height_in_lines = 6,
                    font = "<system/small>",
                },
            },
        },
    }
end

return PluginInfoProvider
