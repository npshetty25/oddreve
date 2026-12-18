'use client';

import React from 'react';
import { BallEvent } from '@/engine/types';
import { callForBall } from '@/engine/stats';

const TONE: Record<string, string> = {
  out: 'bg-[#ff3b30] text-white',
  big: 'bg-[#a3f23d] text-black',
  good: 'bg-[#ffd60a] text-black',
  dot: 'bg-[#e5e5e5] text-black',
  strike: 'bg-[#ff6fb5] text-black',
};

/**
 * Big "YOU 4 vs 2 COMPUTER -> FOUR!" card shown over the arena right after a ball.
 * Remount it (key) for each ball so the animation restarts.
 */
export function BallReveal({
  event,
  isBaseball,
  myName,
  oppName,
  iBatted,
}: {
  event: BallEvent;
  isBaseball: boolean;
  myName: string;
  oppName: string;
  /** Whether the viewing player's side batted on this ball */
  iBatted: boolean;
}) {
  const { headline, tone } = callForBall(event, isBaseball);
  const mine = iBatted ? event.batterThrow : event.bowlerThrow;
  const theirs = iBatted ? event.bowlerThrow : event.batterThrow;
  const runs = !event.isOut && !event.isStrike && event.runsScored > 0 ? `+${event.runsScored}` : null;

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none p-3" aria-live="polite">
      <div className="animate-reveal flex flex-col items-center gap-2 max-w-full">
        <div className="flex items-stretch border-3 sm:border-4 border-black shadow-[4px_4px_0_0_#000] bg-white text-black">
          <div className="px-3 sm:px-4 py-1.5 sm:py-2 flex flex-col items-center bg-[#ffd60a] border-r-3 border-black min-w-[72px]">
            <span className="font-num text-[10px] sm:text-[11px] font-black uppercase truncate max-w-[110px]">{myName}</span>
            <span className="font-display text-4xl sm:text-5xl leading-none">{mine}</span>
          </div>
          <div className="px-2 sm:px-3 flex items-center font-display text-sm sm:text-base">VS</div>
          <div className="px-3 sm:px-4 py-1.5 sm:py-2 flex flex-col items-center bg-[#ff6fb5] border-l-3 border-black min-w-[72px]">
            <span className="font-num text-[10px] sm:text-[11px] font-black uppercase truncate max-w-[110px]">{oppName}</span>
            <span className="font-display text-4xl sm:text-5xl leading-none">{theirs}</span>
          </div>
        </div>
        <div
          className={`${TONE[tone]} border-3 sm:border-4 border-black shadow-[4px_4px_0_0_#000] px-4 sm:px-6 py-1.5 sm:py-2 font-display text-2xl sm:text-4xl leading-none text-center flex items-center gap-3`}
        >
          <span>{headline}</span>
          {runs && <span className="font-num text-lg sm:text-2xl font-black opacity-80">{runs}</span>}
        </div>
      </div>
    </div>
  );
}
