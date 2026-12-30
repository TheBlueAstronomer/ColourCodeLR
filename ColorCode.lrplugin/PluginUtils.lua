--
-- PluginUtils.lua
-- Shared pure-Lua 5.1 helpers and Color Mixer constants for ColorCode.lrplugin.
--

local PluginUtils = {}

function PluginUtils.trim(s)
    if type(s) ~= "string" then
        return ""
    end
    return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

function PluginUtils.normalizePath(p)
    local cleaned = PluginUtils.trim(p)
    if #cleaned >= 2 then
        local first = string.sub(cleaned, 1, 1)
        local last = string.sub(cleaned, -1)
        if (first == '"' and last == '"') or (first == "'" and last == "'") then
            cleaned = PluginUtils.trim(string.sub(cleaned, 2, -2))
        end
    end
    return cleaned
end

PluginUtils.COLOR_MIXER_BANDS = {
    "Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta",
}

PluginUtils.COLOR_MIXER_PREFIXES = {
    "HueAdjustment", "SaturationAdjustment", "LuminanceAdjustment",
}

return PluginUtils
