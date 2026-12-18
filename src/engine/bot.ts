import { GameMode, ThrowValue } from './types';
import { cricketBallRule, baseballBallRule } from './rules';

/**
 * Computer opponent.
 *  - casual: throws uniformly at random (the classic game).
 *  - pro: remembers how often the player throws each number (and what they throw after
 *    each number), predicts the next throw, and picks the throw with the best expected
 *    result under the real ball rules. It keeps some randomness so it cannot be read either.
 */
export type BotLevel = 'casual' | 'pro';
export type BotRole = 'bat' | 'bowl';

const VALUES: ThrowValue[] = [0, 1, 2, 3, 4, 5, 6];

export interface BotMemory {
  /** How often the player threw each value */
  counts: number[];
  /** transitions[a][b]: how often the player threw b right after a */
  transitions: number[][];
  /** The player's previous throw */
  last: ThrowValue | null;
}

export function createBotMemory(): BotMemory {
  return {
    counts: VALUES.map(() => 0),
    transitions: VALUES.map(() => VALUES.map(() => 0)),
    last: null,
  };
}

/** Returns a new memory that includes the player's latest throw. */
export function rememberThrow(memory: BotMemory, value: ThrowValue): BotMemory {
  const counts = memory.counts.slice();
  counts[value] += 1;
  const transitions = memory.transitions.map((row) => row.slice());
  if (memory.last !== null) transitions[memory.last][value] += 1;
  return { counts, transitions, last: value };
}

/** Probability of each next throw by the player (0..6), smoothed so nothing is ruled out. */
export function predictPlayer(memory: BotMemory): number[] {
  const row = memory.last !== null ? memory.transitions[memory.last] : null;
  const weights = VALUES.map((v) => 1 + memory.counts[v] + (row ? 2 * row[v] : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  return weights.map((w) => w / total);
}

export interface BotContext {
  level: BotLevel;
  role: BotRole;
  mode: GameMode;
  memory: BotMemory;
  /** Baseball: the batter's current consecutive strikes */
  strikes?: number;
  rng?: () => number;
}

/** How good a ball outcome is for the batter (runs, minus a heavy cost for getting out). */
function batterValue(mode: GameMode, batter: ThrowValue, bowler: ThrowValue, strikes: number): number {
  const rule = mode === 'baseball' ? baseballBallRule : cricketBallRule;
  const r = rule.resolveBall(batter, bowler, { currentStrikes: strikes });
  if (r.isOut) return -18;
  if (r.isStrike) return -3;
  return r.runs;
}

function randomThrow(rng: () => number): ThrowValue {
  return Math.min(6, Math.floor(rng() * 7)) as ThrowValue;
}

/** Picks the computer's throw for one ball (or the toss, where any value is as good). */
export function botThrow(ctx: BotContext): ThrowValue {
  const rng = ctx.rng ?? Math.random;
  if (ctx.level === 'casual') return randomThrow(rng);

  const p = predictPlayer(ctx.memory);
  const strikes = ctx.strikes ?? 0;

  // Expected value of each candidate throw from the computer's side.
  const scores = VALUES.map((mine) =>
    VALUES.reduce<number>((sum, theirs) => {
      const v =
        ctx.role === 'bat'
          ? batterValue(ctx.mode, mine, theirs, strikes)
          : -batterValue(ctx.mode, theirs, mine, strikes);
      return sum + p[theirs] * v;
    }, 0)
  );

  // Softmax: usually the best throw, sometimes a close one. 1 in 6 balls is plain random.
  if (rng() < 1 / 6) return randomThrow(rng);
  const temperature = 1.2;
  const best = Math.max(...scores);
  const weights = scores.map((s) => Math.exp((s - best) / temperature));
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = rng() * total;
  for (let i = 0; i < VALUES.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return VALUES[i];
  }
  return VALUES[VALUES.length - 1];
}
