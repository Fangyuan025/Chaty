import { platform } from "@tauri-apps/plugin-os";

/** Running on macOS — where the shortcut key is ⌘ and MLX runs. */
export const IS_MAC = (() => {
  try {
    return platform() === "macos";
  } catch {
    // Read as the module loads, so also where there is no window: a test.
    return typeof navigator !== "undefined" && /mac/i.test(navigator.userAgent);
  }
})();

/** How the shortcut modifier is written: "⌘" on macOS, "Ctrl+" elsewhere —
 *  "⌘/Ctrl+Enter" made everyone read past the key that was not theirs. */
export const MOD = IS_MAC ? "⌘" : "Ctrl+";
