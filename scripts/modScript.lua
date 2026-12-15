-- Executed by the mod manager when this mod is mounted. Keeping the GE
-- extension loaded (manual unload mode) makes saved per-part paints reapply
-- on vehicle spawn even when the UI app is not part of the layout.
setExtensionUnloadMode('freeroam_vehiclePartsPainting', 'manual')
extensions.load('freeroam_vehiclePartsPainting')
