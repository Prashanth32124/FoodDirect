"use client";

/**
 * Client-side Web Audio chime & Browser Notification helpers for live
 * Merchant Kitchen Queue and Driver Dispatch alerts (zero external audio files).
 */

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "granted") {
    return "granted";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function sendBrowserNotification(title: string, body: string): void {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return;
  }
  if (Notification.permission !== "granted") {
    return;
  }
  try {
    new Notification(title, { body });
  } catch {
    // Some browsers require service worker notifications in background tabs
  }
}

export function playChimeBeep(audioCtx: AudioContext | null): void {
  if (!audioCtx) {
    return;
  }
  try {
    if (audioCtx.state === "suspended") {
      void audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const tones = [
      { freq: 880, start: 0, duration: 0.16 },
      { freq: 1100, start: 0.18, duration: 0.22 },
    ];

    for (const tone of tones) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(tone.freq, now + tone.start);

      gain.gain.setValueAtTime(0.001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(0.18, now + tone.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(
        0.001,
        now + tone.start + tone.duration
      );

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + tone.start);
      osc.stop(now + tone.start + tone.duration + 0.02);
    }
  } catch {
    // Ignore audio errors if browser blocks autoplay
  }
}
