return {
    LrSdkVersion = 13.0,
    LrSdkMinimumVersion = 13.0, -- Point Color was introduced in Lightroom Classic 13.0

    LrToolkitIdentifier = "com.colorcode.lrc",
    LrPluginName = "ColorCode",

    LrPluginInfoProvider = "PluginInfoProvider.lua",

    -- Register under LrExportMenuItems (NOT LrLibraryMenuItems) so the menu items
    -- remain accessible in File -> Plug-in Extras while working in the Develop module.
    LrExportMenuItems = {
        {
            title = "ColorCode...",
            file = "RunColorCode.lua",
            enabledWhen = "photosSelected",
        },
        {
            title = "ColorCode: Inspect PointColors",
            file = "InspectPointColors.lua",
            enabledWhen = "photosSelected",
        },
        {
            title = "ColorCode: Calibrate Engine",
            file = "CalibrateColorEngine.lua",
            enabledWhen = "photosSelected",
        },
    },

    VERSION = { major = 0, minor = 1, revision = 0, build = 1 },
}
