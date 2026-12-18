'use client';

import React from 'react';
import { MatchState, BallEvent } from '@/engine/types';
import { currentStrikesOf } from '@/engine/match';

interface ScoreboardProps {
  match: MatchState;
  lastEvent: BallEvent | null;
  myTeamId?: 'team_a' | 'team_b';
}

export function Scoreboard({ match, myTeamId = 'team_a' }: ScoreboardProps) {
  if (!match) return null;
  const currentInnings = match.phase === 'innings2' ? match.innings2 : match.innings1;
  const isSecondInnings = match.phase === 'innings2';
  const isBaseball = match.mode === 'baseball';
  const isMatchOver = match.phase === 'match_over';
  const inPlay = match.phase === 'innings1' || match.phase === 'innings2' || match.phase === 'innings_break';

  // Consecutive strikes on the active batter in baseball mode
  const currentStrikes = isBaseball ? currentStrikesOf(currentInnings) : 0;

  const inningsOf = (teamId: string) =>
    match.innings1.battingTeamId === teamId
      ? match.innings1
      : match.innings2?.battingTeamId === teamId
      ? match.innings2
      : null;

  // "out" / "not out" for 1v1, wickets for 2v2 — only for a side that has batted.
  const statusLabel = (team: MatchState['teamA']): string | null => {
    const inn = inningsOf(team.id);
    if (!inn) return null;
    if (match.format === '2v2') return `/${inn.wickets}${isBaseball ? ' outs' : ''}`;
    if (inn.wickets >= team.players.length) return 'out';
    return isMatchOver ? 'not out' : null;
  };

  const battingId = currentInnings?.battingTeamId;
  const runsNeeded =
    match.target !== null && isSecondInnings && match.innings2 ? Math.max(0, match.target - match.innings2.score) : null;

  const side = (team: MatchState['teamA'], align: 'left' | 'right') => {
    const inn = inningsOf(team.id);
    const status = statusLabel(team);
    const isMe = team.id === myTeamId;
    const name = team.name === 'Team A' ? 'YOU' : team.name.toUpperCase();
    const role =
      !inPlay || isMatchOver || !battingId
        ? null
        : battingId === team.id
        ? { text: 'BAT', cls: 'bg-[#a3f23d]' }
        : { text: isBaseball ? 'PITCH' : 'BOWL', cls: 'bg-[#4dabf7]' };
    const right = align === 'right';
    return (
      <div className={`flex-1 min-w-0 flex flex-col ${right ? 'items-end text-right' : 'items-start text-left'}`}>
        <div className={`flex items-center gap-1.5 max-w-full ${right ? 'flex-row-reverse' : ''}`}>
          <span className="font-num text-[11px] sm:text-xs font-black text-[#a3f23d] uppercase tracking-wider truncate">
            {name}
            {isMe && team.name !== 'Team A' ? ' (YOU)' : ''}
          </span>
          {role && (
            <span className={`px-1.5 py-px ${role.cls} text-black font-num text-[9px] font-black rounded-full flex-shrink-0`}>
              {role.text}
            </span>
          )}
        </div>
        <div className={`flex items-baseline gap-1.5 ${right ? 'flex-row-reverse' : ''}`}>
          <span className="font-display text-3xl sm:text-4xl font-black text-white leading-none tabular-nums">
            {inn?.score ?? 0}
          </span>
          {status && (
            <span className={`font-num text-xs font-bold lowercase ${status === 'out' ? 'text-[#ff6fb5]' : 'text-[#888]'}`}>
              {status}
            </span>
          )}
          {inn && inn.balls > 0 && <span className="font-num text-[10px] text-[#777]">{inn.balls}b</span>}
        </div>
      </div>
    );
  };

  const tossWinnerIsMe = match.toss.winnerTeamId === myTeamId;
  const otherName = (myTeamId === 'team_a' ? match.teamB : match.teamA).name.toUpperCase();

  return (
    <div className="w-full flex-shrink-0">
      <div className="bg-black text-white border-3 sm:border-4 border-black shadow-[4px_4px_0_0_#000] px-3 pt-1.5 pb-1.5 select-none">
        <div className="flex items-center justify-between gap-2">
          {side(match.teamA, 'left')}

          <div className="flex flex-col items-center justify-center flex-shrink-0">
            <div className="w-7 h-7 bg-[#ff6fb5] border-2 border-black flex items-center justify-center font-display text-sm text-black">
              v
            </div>
            {isBaseball && inPlay && !isMatchOver && (
              <div className="mt-1 flex items-center gap-1" title={`${currentStrikes} of 3 strikes`}>
                {[1, 2, 3].map((s) => (
                  <div
                    key={s}
                    className={`w-2.5 h-2.5 rounded-full border border-black ${s <= currentStrikes ? 'bg-[#ffd60a]' : 'bg-[#444]'}`}
                  />
                ))}
              </div>
            )}
          </div>

          {side(match.teamB, 'right')}
        </div>

        {/* 2v2: who is batting and bowling right now */}
        {match.format === '2v2' && currentInnings && inPlay && !isMatchOver && (
          <div className="mt-1 pt-1 border-t border-[#333] flex items-center justify-between text-[10px] font-num text-[#aaa]">
            <div>
              <span className="text-[#a3f23d] font-bold">Batter:</span>{' '}
              {[...match.teamA.players, ...match.teamB.players].find((p) => p.id === currentInnings.activeBatterId)?.name}
            </div>
            <div>
              <span className="text-[#ffd60a] font-bold">{isBaseball ? 'Pitcher:' : 'Bowler:'}</span>{' '}
              {[...match.teamA.players, ...match.teamB.players].find((p) => p.id === currentInnings.activeBowlerId)?.name}
            </div>
          </div>
        )}

        {match.phase === 'innings1' && match.toss.winnerTeamId && match.toss.choice && (
          <div className="mt-1.5 -mx-3 -mb-1.5 bg-[#ffd60a] border-t-2 border-black py-0.5 px-2 text-center">
            <span className="font-num text-[10px] sm:text-[11px] font-black uppercase text-black tracking-wider">
              {tossWinnerIsMe ? 'YOU' : otherName} WON THE TOSS & CHOSE TO{' '}
              {match.toss.choice === 'bat' ? 'BAT' : isBaseball ? 'PITCH' : 'BOWL'} FIRST
            </span>
          </div>
        )}

        {(isSecondInnings || isMatchOver) && match.target !== null && (
          <div className="mt-1.5 -mx-3 -mb-1.5 bg-[#ffd60a] border-t-2 border-black py-0.5 px-2 text-center">
            <span className="font-num text-[11px] sm:text-xs font-black uppercase text-black tracking-wider">
              {isMatchOver
                ? `TARGET WAS ${match.target}`
                : runsNeeded === 1
                ? 'SCORES LEVEL - 1 RUN TO WIN'
                : `TARGET ${match.target} · NEED ${runsNeeded} TO WIN`}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
