import { describe, it, expect } from 'vitest';
import { botThrow, createBotMemory, predictPlayer, rememberThrow, BotMemory } from '../bot';
import { ThrowValue } from '../types';

/** Small seeded generator so the statistics below are repeatable. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function memoryOf(throws: ThrowValue[]): BotMemory {
  return throws.reduce(rememberThrow, createBotMemory());
}

function tally(n: number, pick: () => ThrowValue): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) out[pick()] += 1;
  return out;
}

describe('bot memory', () => {
  it('counts throws and what follows what, without changing the old memory', () => {
    const empty = createBotMemory();
    const m1 = rememberThrow(empty, 3);
    const m2 = rememberThrow(m1, 5);
    expect(empty.counts.every((c) => c === 0)).toBe(true);
    expect(m2.counts[3]).toBe(1);
    expect(m2.counts[5]).toBe(1);
    expect(m2.transitions[3][5]).toBe(1);
    expect(m2.last).toBe(5);
  });

  it('predicts the habits of the player and never rules a number out', () => {
    const p = predictPlayer(memoryOf([4, 4, 4, 4, 4, 2]));
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(p[4]).toBeGreaterThan(p[2]);
    expect(Math.min(...p)).toBeGreaterThan(0);
  });
});

describe('casual computer', () => {
  it('throws every number from 0 to 6, roughly evenly', () => {
    const rng = seeded(1);
    const counts = tally(7000, () =>
      botThrow({ level: 'casual', role: 'bowl', mode: 'cricket', memory: createBotMemory(), rng })
    );
    counts.forEach((c) => expect(c).toBeGreaterThan(800));
  });
});

describe('pro computer', () => {
  it('bowls the number a predictable batter keeps throwing', () => {
    const rng = seeded(2);
    const memory = memoryOf(Array(20).fill(4));
    const counts = tally(1000, () => botThrow({ level: 'pro', role: 'bowl', mode: 'cricket', memory, rng }));
    expect(counts[4] / 1000).toBeGreaterThan(0.6);
  });

  it('bats away from the number the player keeps bowling', () => {
    const rng = seeded(3);
    const memory = memoryOf(Array(20).fill(6));
    const counts = tally(1000, () => botThrow({ level: 'pro', role: 'bat', mode: 'cricket', memory, rng }));
    expect(counts[6] / 1000).toBeLessThan(0.1);
    // ...and still goes for big runs
    expect(counts[5] + counts[4]).toBeGreaterThan(counts[0] + counts[1]);
  });

  it('dismisses a predictable batter much sooner than the casual computer', () => {
    const balls = (level: 'casual' | 'pro', seed: number) => {
      const rng = seeded(seed);
      let memory = createBotMemory();
      let total = 0;
      for (let game = 0; game < 200; game++) {
        for (let ball = 1; ball < 200; ball++) {
          const batter: ThrowValue = rng() < 0.7 ? 6 : 3; // a player who loves sixes
          const bowler = botThrow({ level, role: 'bowl', mode: 'cricket', memory, rng });
          memory = rememberThrow(memory, batter);
          if (batter === bowler) {
            total += ball;
            break;
          }
        }
      }
      return total / 200;
    };
    expect(balls('pro', 4)).toBeLessThan(balls('casual', 4) / 2);
  });

  it('pitches strikes (one away) against a predictable baseball batter', () => {
    const rng = seeded(5);
    const memory = memoryOf(Array(20).fill(3));
    const counts = tally(1000, () => botThrow({ level: 'pro', role: 'bowl', mode: 'baseball', memory, rng }));
    expect((counts[2] + counts[4]) / 1000).toBeGreaterThan(0.6);
  });
});
