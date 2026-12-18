import { BallEvent, InningsState, MatchState } from './types';

export interface InningsSummary {
  teamId: string;
  teamName: string;
  score: number;
  wickets: number;
  balls: number;
  fours: number;
  /** Balls worth 6 or more (baseball doubles can be worth up to 12) */
  sixes: number;
  dots: number;
  events: BallEvent[];
}

export function summarizeInnings(match: MatchState, innings: InningsState | null | undefined): InningsSummary | null {
  if (!innings || !innings.battingTeamId) return null;
  const team = innings.battingTeamId === match.teamA.id ? match.teamA : match.teamB;
  const scoring = innings.events.filter((e) => !e.isOut && !e.isStrike);
  return {
    teamId: team.id,
    teamName: team.name,
    score: innings.score,
    wickets: innings.wickets,
    balls: innings.balls,
    fours: scoring.filter((e) => e.runsScored === 4).length,
    sixes: scoring.filter((e) => e.runsScored >= 6).length,
    dots: scoring.filter((e) => e.runsScored === 0).length,
    events: innings.events,
  };
}

/** The innings a team batted in, if it has batted. */
export function inningsOfTeam(match: MatchState, teamId: string): InningsState | null {
  if (match.innings1.battingTeamId === teamId) return match.innings1;
  if (match.innings2?.battingTeamId === teamId) return match.innings2;
  return null;
}

/** Short label for one ball, as used in the ball-by-ball strip. */
export function ballLabel(ball: BallEvent, isBaseball: boolean): string {
  if (ball.isOut) return isBaseball ? 'K' : 'W';
  if (ball.isStrike) return 'S';
  return `${ball.runsScored}`;
}

/** Tailwind colours for one ball chip. */
export function ballChipClass(ball: BallEvent): string {
  if (ball.isOut) return 'bg-[#ff3b30] text-white';
  if (ball.isDouble) return 'bg-[#a3f23d] text-black';
  if (ball.isStrike) return 'bg-[#ffd60a] text-black';
  if (ball.runsScored === 0) return 'bg-[#444] text-white';
  if (ball.runsScored >= 6) return 'bg-[#ff6fb5] text-black';
  if (ball.runsScored >= 4) return 'bg-[#4dabf7] text-black';
  return 'bg-white text-black';
}

/** Big one-word call for a ball, plus a varied commentary line. */
export function callForBall(ball: BallEvent, isBaseball: boolean): { headline: string; tone: 'out' | 'big' | 'good' | 'dot' | 'strike' } {
  const pick = (options: string[]) => options[ball.ballNumber % options.length];
  if (isBaseball) {
    if (ball.isOut) return { headline: pick(['STRIKE 3! OUT!', 'STRUCK OUT!', 'GRAB A SEAT!']), tone: 'out' };
    if (ball.isStrike) return { headline: pick(['STRIKE!', 'SWING AND A MISS!', 'STRIKE CALLED!']), tone: 'strike' };
    if (ball.isDouble) return { headline: pick(['DOUBLE RUNS!', 'DOUBLED UP!']), tone: 'big' };
    if (ball.runsScored >= 5) return { headline: pick(['HOME RUN!', 'OUTTA HERE!']), tone: 'big' };
    if (ball.runsScored === 0) return { headline: 'NO HIT', tone: 'dot' };
    return { headline: pick(['BASE HIT!', 'SAFE!', 'NICE CONTACT!']), tone: 'good' };
  }
  if (ball.isOut) return { headline: pick(['OUT!', 'GONE!', 'WICKET!', 'BOWLED HIM!']), tone: 'out' };
  if (ball.runsScored === 6) return { headline: pick(['SIX!', 'MAXIMUM!', 'INTO THE STANDS!']), tone: 'big' };
  if (ball.runsScored === 4) return { headline: pick(['FOUR!', 'BOUNDARY!', 'CRACKING SHOT!']), tone: 'big' };
  if (ball.runsScored === 0) return { headline: pick(['DOT BALL', 'NO RUN', 'BLOCKED']), tone: 'dot' };
  if (ball.runsScored === 5) return { headline: pick(['FIVE!', 'HIGH FIVE!']), tone: 'good' };
  if (ball.runsScored === 1) return { headline: pick(['QUICK SINGLE', 'ONE RUN', 'TAKES ONE']), tone: 'good' };
  return { headline: `${ball.runsScored} RUNS`, tone: 'good' };
}

/** "Need 12 to win", "Scores level - 1 to win", or null outside a chase. */
export function chaseLine(match: MatchState): string | null {
  if (match.phase !== 'innings2' || !match.innings2 || match.target === null) return null;
  const need = match.target - match.innings2.score;
  if (need <= 0) return null;
  if (need === 1) return 'Scores level - 1 run to win';
  return `Need ${need} to win`;
}

/**
 * Both throws of a ball from one side's point of view. Uses the ball itself to tell who batted,
 * so it stays right across the change of innings and at the end of the match.
 */
export function throwsForSide(
  ball: BallEvent,
  team: { players: { id: string }[] }
): { sideBatted: boolean; mine: number; theirs: number } {
  const sideBatted = team.players.some((p) => p.id === ball.batterId);
  return {
    sideBatted,
    mine: sideBatted ? ball.batterThrow : ball.bowlerThrow,
    theirs: sideBatted ? ball.bowlerThrow : ball.batterThrow,
  };
}
