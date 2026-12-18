import { describe, it, expect } from 'vitest';
import { pickThrow, mostCommon, ThrowSample, THROW_CAPTURE_MS } from '../capture';
import { ThrowValue } from '../../engine/types';

const THROW_AT = 10_000;
const CAPTURE_AT = THROW_AT + THROW_CAPTURE_MS;

/** One reading every 33ms (about 30 fps) from `from` to `to` (relative to THROW). */
function readings(from: number, to: number, count: ThrowValue): ThrowSample[] {
  const out: ThrowSample[] = [];
  for (let t = from; t <= to; t += 33) out.push({ at: THROW_AT + t, count });
  return out;
}

describe('pickThrow', () => {
  it('reads a player who reveals their number when THROW appears (fist shaken before)', () => {
    const samples = [...readings(-1500, 180, 0), ...readings(200, 800, 4)];
    expect(pickThrow(samples, THROW_AT, CAPTURE_AT)).toBe(4);
  });

  it('reads a player who already shows the number on "1" and holds it', () => {
    const samples = readings(-900, 800, 5);
    expect(pickThrow(samples, THROW_AT, CAPTURE_AT)).toBe(5);
  });

  it('falls back to the reading before THROW when the hand left the frame at THROW', () => {
    const samples = [...readings(-900, 100, 3), ...readings(160, 200, 2)]; // 2 noisy frames after
    expect(pickThrow(samples, THROW_AT, CAPTURE_AT)).toBe(3);
  });

  it('ignores transitional frames while a hand opens up', () => {
    // fist -> passes through 2 and 3 for a frame or two -> settles on 5
    const samples = [
      ...readings(-600, 150, 0),
      { at: THROW_AT + 190, count: 2 as ThrowValue },
      { at: THROW_AT + 220, count: 3 as ThrowValue },
      ...readings(250, 800, 5),
    ];
    expect(pickThrow(samples, THROW_AT, CAPTURE_AT)).toBe(5);
  });

  it('returns null when no hand was seen at all (re-ball)', () => {
    expect(pickThrow([], THROW_AT, CAPTURE_AT)).toBeNull();
    // readings from long before the countdown do not count
    expect(pickThrow(readings(-2500, -1200, 6), THROW_AT, CAPTURE_AT)).toBeNull();
  });

  it('uses a few late readings when nothing else was seen', () => {
    const samples = readings(300, 340, 1); // 2 readings only
    expect(pickThrow(samples, THROW_AT, CAPTURE_AT)).toBe(1);
  });

  it('ignores readings after the capture moment', () => {
    const samples = [...readings(200, 800, 2), ...readings(850, 1500, 6)];
    expect(pickThrow(samples, THROW_AT, CAPTURE_AT)).toBe(2);
  });
});

describe('mostCommon', () => {
  it('breaks ties in favour of the latest value', () => {
    expect(
      mostCommon([
        { at: 1, count: 2 },
        { at: 2, count: 2 },
        { at: 3, count: 6 },
        { at: 4, count: 6 },
      ])
    ).toBe(6);
  });
});
