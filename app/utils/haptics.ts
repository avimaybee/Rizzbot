// Haptics via the Vibration API only. Devices/browsers without navigator.vibrate
// (e.g. iOS Safari) simply get no-op haptics — never an audible fallback.
function hapticsAllowed(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem("rizzbot_haptics") !== "off";
  } catch {
    return true;
  }
}

function vibrate(pattern: number | number[]) {
  if (!hapticsAllowed()) return;
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Vibration can be blocked by permissions policy; haptics are best-effort.
  }
}

export const haptics = {
  light: () => vibrate(10),
  medium: () => vibrate(20),
  heavy: () => vibrate(40),
  success: () => vibrate([10, 30, 10]),
  error: () => vibrate([50, 50, 50]),
};
