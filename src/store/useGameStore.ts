'use client';

import { create } from 'zustand';
import {
  MatchState,
  ThrowValue,
  TossCall,
  TossChoice,
  GameMode,
  GameFormat,
  BallEvent,
} from '@/engine/types';
import {
  createInitialMatch,
  setTossCall,
  resolveTossThrows,
  selectTossChoice,
  startInnings2,
  playBall,
  currentStrikesOf,
} from '@/engine/match';
import { BotLevel, BotMemory, botThrow, createBotMemory, rememberThrow } from '@/engine/bot';

export type OpponentType = 'human' | 'computer';

export interface SeriesScore {
  teamA: number;
  teamB: number;
  ties: number;
}

const BOT_LEVEL_KEY = 'oddoreve-bot-level';
const EMPTY_SERIES: SeriesScore = { teamA: 0, teamB: 0, ties: 0 };
const COMPUTER_TOSS_CALL_MS = 1500;

function savedBotLevel(): BotLevel {
  if (typeof window === 'undefined') return 'casual';
  try {
    return localStorage.getItem(BOT_LEVEL_KEY) === 'pro' ? 'pro' : 'casual';
  } catch {
    return 'casual';
  }
}

interface GameStore {
  match: MatchState;
  opponentType: OpponentType;
  lastBallEvent: BallEvent | null;
  ballCycle: number;
  pendingThrows: {
    teamA: ThrowValue | null;
    teamB: ThrowValue | null;
  };
  /** How hard the computer plays */
  botLevel: BotLevel;
  /** What the computer has learned about the player, per player role */
  botMemory: { bat: BotMemory; bowl: BotMemory };
  /** Matches won in a row of rematches against the computer */
  series: SeriesScore;

  // Actions
  initMatch: (params?: {
    mode?: GameMode;
    format?: GameFormat;
    maxOvers?: number;
    teamAName?: string;
    teamBName?: string;
    teamAPlayers?: string[];
    teamBPlayers?: string[];
    opponentType?: OpponentType;
    /** Keep the running series score (play again) instead of starting a new one */
    keepSeries?: boolean;
  }) => void;
  setBotLevel: (level: BotLevel) => void;
  /** Reads the saved difficulty (browser storage is only there after hydration). */
  loadBotLevel: () => void;
  setMode: (mode: GameMode) => void;
  setFormat: (format: GameFormat) => void;
  setOpponentType: (opponentType: OpponentType) => void;
  callToss: (callerTeamId: string, call: TossCall) => void;
  chooseToss: (choice: TossChoice) => void;
  setPlayerThrow: (teamId: 'team_a' | 'team_b', value: ThrowValue) => void;
  submitPendingThrows: () => void;
  startSecondInnings: () => void;
  resetMatch: () => void;
}


function addResult(series: SeriesScore, match: MatchState): SeriesScore {
  const winner = match.result?.winnerTeamId;
  if (winner === match.teamA.id) return { ...series, teamA: series.teamA + 1 };
  if (winner === match.teamB.id) return { ...series, teamB: series.teamB + 1 };
  return { ...series, ties: series.ties + 1 };
}

export const useGameStore = create<GameStore>((set, get) => ({
  match: createInitialMatch({
    mode: 'cricket',
    format: '1v1',
    teamAName: 'You',
    teamBName: 'Computer',
  }),
  opponentType: 'computer',
  lastBallEvent: null,
  ballCycle: 0,
  pendingThrows: {
    teamA: null,
    teamB: null,
  },
  botLevel: 'casual',
  botMemory: { bat: createBotMemory(), bowl: createBotMemory() },
  series: EMPTY_SERIES,

  setBotLevel: (level) => {
    try {
      localStorage.setItem(BOT_LEVEL_KEY, level);
    } catch {}
    set({ botLevel: level });
  },

  loadBotLevel: () => set({ botLevel: savedBotLevel() }),

  initMatch: (params) => {
    const opp = params?.opponentType ?? get().opponentType;
    const series = params?.keepSeries ? get().series : EMPTY_SERIES;
    const played = series.teamA + series.teamB + series.ties;
    // The toss call alternates match by match, against the computer too.
    const tossCallerTeamId = played % 2 === 1 ? 'team_b' : 'team_a';
    const match = createInitialMatch({
      ...params,
      teamAName: params?.teamAName ?? 'You',
      teamBName: params?.teamBName ?? (opp === 'computer' ? 'Computer' : 'Friend'),
      tossCallerTeamId,
    });
    set({
      opponentType: opp,
      series,
      match,
      lastBallEvent: null,
      ballCycle: 0,
      pendingThrows: { teamA: null, teamB: null },
    });

    if (opp === 'computer' && tossCallerTeamId === 'team_b') {
      setTimeout(() => {
        // Only call if this is still the same match waiting on the computer.
        if (get().match !== match) return;
        get().callToss(match.teamB.id, Math.random() < 0.5 ? 'odd' : 'even');
      }, COMPUTER_TOSS_CALL_MS);
    }
  },

  setMode: (mode) => {
    const { match } = get();
    set({
      match: createInitialMatch({
        mode,
        format: match.format,
        maxOvers: match.maxOvers,
        teamAName: match.teamA.name,
        teamBName: match.teamB.name,
      }),
      lastBallEvent: null,
      ballCycle: 0,
      pendingThrows: { teamA: null, teamB: null },
    });
  },

  setFormat: (format) => {
    const { match } = get();
    set({
      match: createInitialMatch({
        mode: match.mode,
        format,
        teamAName: match.teamA.name,
        teamBName: match.teamB.name,
      }),
      lastBallEvent: null,
      ballCycle: 0,
      pendingThrows: { teamA: null, teamB: null },
    });
  },

  setOpponentType: (opponentType) => {
    set({
      opponentType,
      match: createInitialMatch({
        mode: get().match.mode,
        format: get().match.format,
        teamAName: 'You',
        teamBName: opponentType === 'computer' ? 'Computer' : 'Friend',
      }),
      lastBallEvent: null,
      ballCycle: 0,
      pendingThrows: { teamA: null, teamB: null },
    });
  },

  callToss: (callerTeamId, call) => {
    const { match } = get();
    const nextState = setTossCall(match, callerTeamId, call);
    // DO NOT pre-generate or leak computer's throw! It is thrown simultaneously on throw step.
    set({
      match: nextState,
      pendingThrows: { teamA: null, teamB: null },
      ballCycle: get().ballCycle + 1,
    });
  },

  chooseToss: (choice) => {
    const { match } = get();
    const nextState = selectTossChoice(match, choice);
    set({
      match: nextState,
      pendingThrows: { teamA: null, teamB: null },
      ballCycle: get().ballCycle + 1,
    });
  },

  setPlayerThrow: (teamId, value) => {
    if (value < 0 || value > 6) return;

    const { match, opponentType } = get();

    // 1. TOSS THROW FLOW
    if (match.phase === 'toss_throw') {
      if (opponentType === 'computer' && teamId === 'team_a') {
        // Any toss throw is as good as another, so the computer throws at random.
        const compThrow = botThrow({ level: 'casual', role: 'bat', mode: match.mode, memory: createBotMemory() });
        const nextState = resolveTossThrows(match, value, compThrow);

        // If computer won toss, show toss_result first, then proceed to innings1 after a delay
        if (nextState.toss.winnerTeamId === match.teamB.id) {
          // A pro computer prefers to chase (it then knows the target).
          const compChoice: TossChoice =
            get().botLevel === 'pro' ? 'bowl' : Math.random() > 0.5 ? 'bat' : 'bowl';
          // Store choice on toss object so UI displays what computer chose!
          const stateWithChoice = {
            ...nextState,
            toss: {
              ...nextState.toss,
              choice: compChoice,
            },
          };
          set({
            match: stateWithChoice,
            pendingThrows: { teamA: null, teamB: null },
            ballCycle: get().ballCycle + 1,
          });

          // Wait 2.5 seconds so user clearly sees who won and what computer picked
          setTimeout(() => {
            const currentMatch = get().match;
            if (currentMatch.phase === 'toss_result') {
              const chosenState = selectTossChoice(currentMatch, compChoice);
              set({
                match: chosenState,
                pendingThrows: { teamA: null, teamB: null },
                ballCycle: get().ballCycle + 1,
              });
            }
          }, 2400);
        } else {
          set({
            match: nextState,
            pendingThrows: { teamA: null, teamB: null },
            ballCycle: get().ballCycle + 1,
          });
        }
      } else {
        // Human vs Human toss
        const currentPending = { ...get().pendingThrows };
        currentPending[teamId === 'team_a' ? 'teamA' : 'teamB'] = value;
        set({ pendingThrows: currentPending });

        if (currentPending.teamA !== null && currentPending.teamB !== null) {
          const nextState = resolveTossThrows(match, currentPending.teamA, currentPending.teamB);
          set({
            match: nextState,
            pendingThrows: { teamA: null, teamB: null },
            ballCycle: get().ballCycle + 1,
          });
        }
      }
      return;
    }

    // 2. LIVE GAMEPLAY (INNINGS 1 OR 2)
    if (match.phase === 'innings1' || match.phase === 'innings2') {
      const currentPending = { ...get().pendingThrows };
      currentPending[teamId === 'team_a' ? 'teamA' : 'teamB'] = value;

      if (opponentType === 'computer' && teamId === 'team_a') {
        const innings = match.phase === 'innings2' ? match.innings2 : match.innings1;
        const playerRole = innings?.battingTeamId === match.teamA.id ? 'bat' : 'bowl';
        const { botLevel, botMemory } = get();
        const compThrow = botThrow({
          level: botLevel,
          role: playerRole === 'bat' ? 'bowl' : 'bat',
          mode: match.mode,
          memory: botMemory[playerRole],
          strikes: match.mode === 'baseball' ? currentStrikesOf(innings) : 0,
        });

        const { nextState, event } = playBall(match, value, compThrow);
        set({
          match: nextState,
          lastBallEvent: event,
          pendingThrows: { teamA: null, teamB: null },
          ballCycle: get().ballCycle + 1,
          botMemory: { ...botMemory, [playerRole]: rememberThrow(botMemory[playerRole], value) },
          series: nextState.phase === 'match_over' ? addResult(get().series, nextState) : get().series,
        });
        return;
      }

      set({ pendingThrows: currentPending });
      if (currentPending.teamA !== null && currentPending.teamB !== null) {
        get().submitPendingThrows();
      }
    }
  },

  submitPendingThrows: () => {
    const { match, pendingThrows } = get();
    if (pendingThrows.teamA === null || pendingThrows.teamB === null) return;

    const throwA = pendingThrows.teamA;
    const throwB = pendingThrows.teamB;

    if (match.phase === 'innings1' || match.phase === 'innings2') {
      const { nextState, event } = playBall(match, throwA, throwB);
      set({
        match: nextState,
        lastBallEvent: event,
        pendingThrows: { teamA: null, teamB: null },
        ballCycle: get().ballCycle + 1,
        series: nextState.phase === 'match_over' ? addResult(get().series, nextState) : get().series,
      });
    }
  },

  startSecondInnings: () => {
    const { match } = get();
    const nextState = startInnings2(match);
    set({
      match: nextState,
      lastBallEvent: null,
      pendingThrows: { teamA: null, teamB: null },
      ballCycle: get().ballCycle + 1,
    });
  },

  resetMatch: () => {
    const { match } = get();
    set({
      match: createInitialMatch({
        mode: match.mode,
        format: match.format,
        maxOvers: match.maxOvers,
        teamAName: match.teamA.name,
        teamBName: match.teamB.name,
      }),
      lastBallEvent: null,
      ballCycle: 0,
      pendingThrows: { teamA: null, teamB: null },
    });
  },
}));
