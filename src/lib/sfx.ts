'use client';

import { useSyncExternalStore } from 'react';

/**
 * Small synthesized sound effects (no audio files) plus phone vibration.
 * The mute switch is remembered in localStorage.
 */

const MUTE_KEY = 'oddoreve-muted';
const listeners = new Set<() => void>();
let muted: boolean | null = null;
let ctx: AudioContext | null = null;

function readMuted(): boolean {
  if (muted === null) {
    try {
      muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      muted = false;
    }
  }
  return muted;
}

export function isMuted(): boolean {
  return typeof window === 'undefined' ? false : readMuted();
}

export function setMuted(value: boolean) {
  muted = value;
  try {
    localStorage.setItem(MUTE_KEY, value ? '1' : '0');
  } catch {}
  listeners.forEach((l) => l());
}

/** React hook: [muted, toggle] */
export function useMuted(): [boolean, () => void] {
  const value = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => readMuted(),
    () => false
  );
  return [value, () => setMuted(!readMuted())];
}

function audio(): AudioContext | null {
  if (typeof window === 'undefined' || isMuted()) return null;
  try {
    if (!ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Browsers only allow sound after a tap or key press: call this from one. */
export function unlockAudio() {
  audio();
}

function tone(
  freq: number,
  start: number,
  duration: number,
  opts: { type?: OscillatorType; gain?: number; slideTo?: number } = {}
) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + start;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = opts.type ?? 'square';
  osc.frequency.setValueAtTime(freq, t0);
  if (opts.slideTo) osc.frequency.exponentialRampToValueAtTime(opts.slideTo, t0 + duration);
  const peak = opts.gain ?? 0.08;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(g).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

function vibrate(pattern: number | number[]) {
  if (isMuted()) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {}
}

export const sfx = {
  /** 3, 2, 1 */
  tick() {
    tone(660, 0, 0.09);
  },
  /** THROW! */
  go() {
    tone(990, 0, 0.18, { gain: 0.1 });
    vibrate(40);
  },
  /** A throw was read / chosen */
  lock() {
    tone(1400, 0, 0.05, { type: 'triangle', gain: 0.06 });
  },
  runs(n: number) {
    if (n >= 6) {
      [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.07, 0.16, { type: 'triangle', gain: 0.1 }));
      vibrate([30, 40, 30]);
    } else if (n >= 4) {
      [523, 659, 784].forEach((f, i) => tone(f, i * 0.07, 0.14, { type: 'triangle', gain: 0.09 }));
    } else if (n > 0) {
      tone(520 + n * 60, 0, 0.12, { type: 'triangle', gain: 0.08 });
    } else {
      tone(180, 0, 0.15, { type: 'sine', gain: 0.1 });
    }
  },
  strike() {
    tone(300, 0, 0.12, { type: 'square', gain: 0.07 });
  },
  out() {
    tone(330, 0, 0.45, { type: 'sawtooth', gain: 0.08, slideTo: 90 });
    vibrate([120, 60, 120]);
  },
  win() {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, i * 0.11, 0.2, { type: 'triangle', gain: 0.1 }));
    vibrate([60, 50, 60, 50, 120]);
  },
  lose() {
    [392, 370, 349, 262].forEach((f, i) => tone(f, i * 0.22, 0.28, { type: 'sawtooth', gain: 0.06 }));
  },
};
