import { ThrowValue } from '../engine/types';

/**
 * Throw timing. The countdown shows 3 - 2 - 1 - THROW!, and the hand is read in a short
 * window around THROW so both styles of player are understood:
 * - players who reveal their number when THROW appears (most people), and
 * - players who already show it on "1" (how the original game asks for it).
 *
 * The opponent's video is hidden for the whole countdown and capture, so reading a little
 * after THROW cannot be used to react to the other hand.
 */

/** Samples right after THROW are ignored: that is the reaction time of a player revealing on the call. */
export const THROW_REACTION_MS = 150;
/** The hand is locked this long after THROW appears. */
export const THROW_CAPTURE_MS = 800;
/** Fallback window before THROW, for players who showed their number on "1". */
export const PRE_THROW_WINDOW_MS = 600;
/** Fewer readings than this after THROW are treated as noise (e.g. a hand leaving the frame). */
export const MIN_AFTER_SAMPLES = 3;

export interface ThrowSample {
  /** performance.now() when the frame was read */
  at: number;
  count: ThrowValue;
}

/** Most common value; ties go to the value seen most recently. */
export function mostCommon(samples: ThrowSample[]): ThrowValue | null {
  const counts = new Map<ThrowValue, number>();
  let best: ThrowValue | null = null;
  for (const s of samples) {
    const c = (counts.get(s.count) ?? 0) + 1;
    counts.set(s.count, c);
    if (best === null || c >= (counts.get(best) ?? 0)) best = s.count;
  }
  return best;
}

/**
 * Picks the thrown value from the camera readings.
 * @param samples  readings in time order
 * @param throwAt  performance.now() when THROW appeared
 * @param captureAt performance.now() when the hand is locked (normally throwAt + THROW_CAPTURE_MS)
 * @returns the value, or null when no hand was seen at all (the ball is re-thrown)
 */
export function pickThrow(samples: ThrowSample[], throwAt: number, captureAt: number): ThrowValue | null {
  const after = samples.filter((s) => s.at >= throwAt + THROW_REACTION_MS && s.at <= captureAt);
  if (after.length >= MIN_AFTER_SAMPLES) return mostCommon(after);

  const before = samples.filter(
    (s) => s.at >= throwAt - PRE_THROW_WINDOW_MS && s.at < throwAt + THROW_REACTION_MS
  );
  if (before.length > 0) return mostCommon(before);

  return mostCommon(after);
}
