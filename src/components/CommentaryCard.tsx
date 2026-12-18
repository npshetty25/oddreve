'use client';

import React from 'react';
import { MatchState, BallEvent, TossCall, TossChoice } from '@/engine/types';
import { callForBall, chaseLine } from '@/engine/stats';

interface CommentaryCardProps {
  match: MatchState;
  lastEvent: BallEvent | null;
  onCallToss?: (callerTeamId: string, call: TossCall) => void;
  onChooseToss?: (choice: TossChoice) => void;
  onPlayAgain?: () => void;
  /** Shows the match summary again after it was hidden */
  onShowResult?: () => void;
  /** Which team the viewing player belongs to (online play). Defaults to team_a. */
  myTeamId?: 'team_a' | 'team_b';
  /** In 2v2 only the team captain calls the toss / picks bat or bowl. */
  isCaptain?: boolean;
  myName?: string;
  oppName?: string;
}

const btn =
  'px-3 sm:px-4 py-2 border-2 sm:border-3 border-black font-display text-xs sm:text-sm text-black uppercase shadow-[2px_2px_0_0_#000] cursor-pointer active:translate-x-[1px] active:translate-y-[1px] active:shadow-none';

/** The status bar under the arena: what is happening now and what to do. */
export function CommentaryCard({
  match,
  lastEvent,
  onCallToss,
  onChooseToss,
  onPlayAgain,
  onShowResult,
  myTeamId = 'team_a',
  isCaptain = true,
  myName = 'You',
  oppName,
}: CommentaryCardProps) {
  const currentInnings = match.phase === 'innings2' ? match.innings2 : match.innings1;
  const myTeam = myTeamId === 'team_a' ? match.teamA : match.teamB;
  const oppTeam = myTeamId === 'team_a' ? match.teamB : match.teamA;
  const myTeamBatting = currentInnings?.battingTeamId === myTeam.id;
  const isBaseball = match.mode === 'baseball';
  const roleTerm = isBaseball ? 'PITCH' : 'BOWL';
  const them = oppName ?? oppTeam.name;

  let headline = '';
  let detail: React.ReactNode = null;
  let side: React.ReactNode = null;
  let tone = 'bg-[#ffd60a] text-black';

  if (match.phase === 'toss_call') {
    const iCall = match.toss.callerTeamId === myTeam.id && isCaptain;
    headline = iCall ? 'CALL ODD OR EVEN' : 'TOSS';
    detail = iCall
      ? 'Then both throw a number. The total decides who wins the toss.'
      : `Waiting for ${match.toss.callerTeamId === myTeam.id ? 'your captain' : them} to call odd or even...`;
    if (iCall) {
      side = (
        <div className="flex gap-2">
          <button onClick={() => onCallToss?.(myTeam.id, 'odd')} className={`${btn} bg-white`}>
            ODD
          </button>
          <button onClick={() => onCallToss?.(myTeam.id, 'even')} className={`${btn} bg-[#ff6fb5]`}>
            EVEN
          </button>
        </div>
      );
    }
  } else if (match.phase === 'toss_throw') {
    headline = 'TOSS THROW';
    detail = (
      <>
        {match.toss.callerTeamId === myTeam.id ? 'You' : them} called <strong>{match.toss.call.toUpperCase()}</strong>. Show 0 to 6
        when it says THROW and hold it.
      </>
    );
  } else if (match.phase === 'toss_result') {
    const iWon = match.toss.winnerTeamId === myTeam.id;
    const mine = (myTeamId === 'team_a' ? match.toss.teamAThrow : match.toss.teamBThrow) ?? 0;
    const theirs = (myTeamId === 'team_a' ? match.toss.teamBThrow : match.toss.teamAThrow) ?? 0;
    const sum = mine + theirs;
    headline = iWon ? 'YOU WON THE TOSS!' : `${them.toUpperCase()} WON THE TOSS`;
    detail = (
      <>
        You {mine} + {them} {theirs} = <strong>{sum} ({sum % 2 === 0 ? 'EVEN' : 'ODD'})</strong>.{' '}
        {match.toss.callerTeamId === myTeam.id ? 'You' : them} called {match.toss.call}.
      </>
    );
    if (iWon && isCaptain && !match.toss.choice) {
      side = (
        <div className="flex gap-2">
          <button onClick={() => onChooseToss?.('bat')} className={`${btn} bg-white`}>
            BAT FIRST
          </button>
          <button onClick={() => onChooseToss?.('bowl')} className={`${btn} bg-[#ff6fb5]`}>
            {roleTerm} FIRST
          </button>
        </div>
      );
    } else {
      side = (
        <span className="px-2.5 py-1 bg-white border-2 border-black font-num text-[11px] font-black uppercase shadow-[2px_2px_0_0_#000]">
          {match.toss.choice
            ? `${iWon ? 'You' : them} chose to ${match.toss.choice === 'bat' ? 'bat' : roleTerm.toLowerCase()} first`
            : `${iWon ? 'Your captain' : them} is choosing...`}
        </span>
      );
    }
  } else if (match.phase === 'innings_break') {
    headline = 'INNINGS BREAK';
    detail = `Target: ${match.target}. The second innings starts in a moment.`;
  } else if (match.phase === 'match_over') {
    const winner = match.result?.winnerTeamId;
    const iWon = winner === myTeam.id;
    const tie = winner === 'tie' || !winner;
    headline = tie ? 'MATCH TIED' : iWon ? 'YOU WON!' : 'YOU LOST';
    detail = match.result?.marginText;
    tone = tie ? 'bg-[#ffd60a] text-black' : iWon ? 'bg-[#a3f23d] text-black' : 'bg-[#ff3b30] text-white';
    side = (
      <div className="flex gap-2">
        {onShowResult && (
          <button onClick={onShowResult} className={`${btn} bg-white`}>
            RESULT
          </button>
        )}
        <button onClick={onPlayAgain} className={`${btn} bg-black !text-white`}>
          PLAY AGAIN
        </button>
      </div>
    );
  } else if (!lastEvent) {
    headline = myTeamBatting ? 'READY TO BAT' : `READY TO ${roleTerm}`;
    const chase = chaseLine(match);
    detail = chase
      ? `${myTeamBatting ? 'You' : them} ${chase.toLowerCase()}. Show 0 to 6 on THROW.`
      : isBaseball
      ? 'Show 0 to 6 on THROW. One apart = strike, 3 strikes = out, same number = double runs.'
      : 'Show 0 to 6 on THROW and hold it. Same number as the other side = OUT!';
  } else {
    const call = callForBall(lastEvent, isBaseball);
    const iBatted = myTeam.players.some((p) => p.id === lastEvent.batterId);
    const mine = iBatted ? lastEvent.batterThrow : lastEvent.bowlerThrow;
    const theirs = iBatted ? lastEvent.bowlerThrow : lastEvent.batterThrow;
    headline = call.headline;
    if (call.tone === 'out') tone = 'bg-[#ff3b30] text-white';
    else if (call.tone === 'big') tone = 'bg-[#a3f23d] text-black';
    detail = (
      <>
        {myName} {mine} · {them} {theirs}.{' '}
        {lastEvent.isOut
          ? iBatted
            ? 'You are out.'
            : `${them} is out.`
          : `${currentInnings?.score ?? 0} after ${currentInnings?.balls ?? 0} ball${currentInnings?.balls === 1 ? '' : 's'}.`}
      </>
    );
    const chase = chaseLine(match);
    if (chase) {
      side = (
        <span className="px-2.5 py-1 bg-black text-[#ffd60a] border-2 border-black font-num text-xs font-black uppercase whitespace-nowrap">
          {myTeamBatting ? chase : `${them}: ${chase.toLowerCase()}`}
        </span>
      );
    }
  }

  return (
    <div
      className={`w-full ${tone} border-3 sm:border-4 border-black shadow-[4px_4px_0_0_#000] px-3 py-2 flex flex-col sm:flex-row sm:items-center gap-2 flex-shrink-0`}
      aria-live="polite"
    >
      <div className="flex-1 min-w-0">
        <h3 className="font-display text-lg sm:text-2xl uppercase tracking-tight leading-none">{headline}</h3>
        {detail && <p className="font-body text-[11px] sm:text-xs mt-1 leading-snug">{detail}</p>}
      </div>
      {side && <div className="flex-shrink-0">{side}</div>}
    </div>
  );
}
