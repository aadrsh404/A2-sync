/**
 * Cross-platform tactile feedback helper:
 * - Android Chrome / supporting browsers: navigator.vibrate()
 * - iPhone iOS 17.4+ / 18+ (Safari & Brave): toggles a hidden <input type="checkbox" switch>
 *   via its <label> during a user gesture to trigger a crisp native Taptic Engine tap.
 */
let labelEl = null;

export function registerHapticLabel(el) {
  labelEl = el;
}

export function triggerHaptic(pulseMs = 24) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pulseMs);
      return;
    }
  } catch {
    // Ignore
  }

  try {
    if (labelEl) {
      labelEl.click();
    }
  } catch {
    // Ignore on older iOS versions
  }
}
