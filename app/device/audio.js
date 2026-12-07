"use client";
// Playback helpers shared by the Ask screen and the device page.

/**
 * Starts downloading every action's audio at once, so the next clip is already
 * in memory when the one before it ends. The first sound is left to stream, so
 * it can start before it has fully downloaded.
 * @returns {(Promise<string>|null)[]} per action: a playable URL, or null for actions without audio
 */
export function preloadActions(actions) {
  const first = actions.findIndex((a) => a.url);
  return actions.map((a, i) => {
    if (!a.url) return null;
    if (i === first) return Promise.resolve(a.url);
    return fetch(a.url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((b) => URL.createObjectURL(b))
      .catch(() => a.url);
  });
}

export function releasePreloaded(sources) {
  for (const p of sources) p?.then((u) => u.startsWith("blob:") && URL.revokeObjectURL(u));
}

let ctx = null;

/**
 * A quiet two-note chime every couple of seconds while Tandem works on an
 * answer, so a silent wait doesn't sound like it stopped working. Generated with
 * Web Audio; no file to load.
 * @returns {{ stop(): void }}
 */
export function startThinkingSound({ volume = 0.035, everyMs = 1800 } = {}) {
  try {
    ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    ctx.resume?.();
  } catch {
    return { stop() {} };
  }
  let stopped = false;
  const chime = () => {
    if (stopped) return;
    const t = ctx.currentTime;
    for (const [freq, delay] of [[523.25, 0], [659.25, 0.2]]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t + delay);
      gain.gain.linearRampToValueAtTime(volume, t + delay + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.6);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t + delay);
      osc.stop(t + delay + 0.65);
    }
  };
  chime();
  const id = setInterval(chime, everyMs);
  return {
    stop() {
      stopped = true;
      clearInterval(id);
    },
  };
}
