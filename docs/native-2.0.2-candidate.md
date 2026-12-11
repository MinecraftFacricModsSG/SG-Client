# 2.0.2 candidate

Windows cleanup is scheduled after the normal authenticated startup and updater check. Close the launcher normally (and Minecraft first); the detached worker waits for exit, refuses active launcher processes, validates the fixed legacy path and registry entry, runs the legacy uninstaller and repairs shortcuts. It logs each gate and retries on a later startup if no completion marker exists. Keep the existing backup and Electron installer. Do not reopen until cleanup is complete. No Roaming or Preview data is deleted.

No change to the updater restart implementation or Mac/Linux credential support. Real Windows uninstall and update testing is required. The legacy uninstaller may still conflict if a launcher is opened during cleanup.
