'use client';

import React from 'react';
import { MatchState } from '@/engine/types';
import { ballChipClass, ballLabel, summarizeInnings } from '@/engine/stats';

/**
 * Between innings: what the first innings scored, the target, and a timer bar.
 * The second innings starts by itself when the bar runs out (or on START NOW).
 */
export function InningsBreak({
  match,
  myTeamId,
  autoStartMs,
  onStart,
}: {
  match: MatchState;
  myTeamId: 'team_a' | 'team_b';
  autoStartMs: number;
  onStart: () => void;
}) {
  const first = summarizeInnings(match, match.innings1);
  if (!first) return null;
  const isBaseball = match.mode === 'baseball';
  const iBattedFirst = first.teamId === myTeamId;
  const target = match.target ?? first.score + 1;
  const name = iBattedFirst ? 'YOU' : first.teamName.toUpperCase();

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center p-3 bg-black/65 animate-overlay-in">
      <div className="w-full max-w-sm bg-white text-black border-4 border-black shadow-[6px_6px_0_0_#000] max-h-full overflow-y-auto">
        <div className="bg-black text-[#a3f23d] px-3 py-1.5 font-num text-[11px] font-black uppercase tracking-wider flex justify-between">
          <span>Innings break</span>
          <span className="text-white/70">{first.balls} ball{first.balls === 1 ? '' : 's'}</span>
        </div>
        <div className="p-4 space-y-3">
          <div className="text-center">
            <div className="font-num text-xs font-black uppercase text-black/60">{name} scored</div>
            <div className="font-display text-5xl leading-none">{first.score}</div>
            <div className="mt-1 flex justify-center gap-2 font-num text-[11px] font-black uppercase">
              <span className="px-1.5 border-2 border-black bg-[#4dabf7]">{first.fours} × 4s</span>
              <span className="px-1.5 border-2 border-black bg-[#ff6fb5]">{first.sixes} × {isBaseball ? 'big hits' : '6s'}</span>
              <span className="px-1.5 border-2 border-black bg-[#e5e5e5]">{first.dots} dots</span>
            </div>
          </div>

          {first.events.length > 0 && (
            <div className="flex flex-wrap gap-1 justify-center max-h-16 overflow-y-auto">
              {first.events.map((b, i) => (
                <span
                  key={i}
                  title={b.description}
                  className={`w-6 h-6 flex items-center justify-center font-num text-[11px] font-black border-2 border-black ${ballChipClass(b)}`}
                >
                  {ballLabel(b, isBaseball)}
                </span>
              ))}
            </div>
          )}

          <div className="bg-[#ffd60a] border-3 border-black p-2 text-center shadow-[3px_3px_0_0_#000]">
            <div className="font-display text-lg leading-tight">
              {iBattedFirst ? `DEFEND ${first.score}` : `CHASE ${target}`}
            </div>
            <div className="font-num text-[11px] font-bold">
              {iBattedFirst
                ? `Get them out before they reach ${target}.`
                : `You need ${target} to win. ${isBaseball ? 'Watch out for strikes!' : 'Same number = out!'}`}
            </div>
          </div>

          <button onClick={onStart} className="nb-btn nb-btn--lime w-full text-sm border-3">
            START NOW →
          </button>
          <div>
            <div className="h-1.5 bg-black/10 border border-black overflow-hidden">
              <div className="h-full bg-black animate-drain" style={{ animationDuration: `${autoStartMs}ms`, animationDelay: '1.4s' }} />
            </div>
            <p className="font-num text-[10px] text-black/60 text-center mt-1">The second innings starts automatically.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
