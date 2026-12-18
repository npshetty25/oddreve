'use client';

import React, { useEffect, useState } from 'react';
import confetti from 'canvas-confetti';
import { Check, EyeOff, Share2 } from 'lucide-react';
import { MatchState } from '@/engine/types';
import { ballChipClass, ballLabel, callForBall, InningsSummary, summarizeInnings, throwsForSide } from '@/engine/stats';

export interface SeriesView {
  mine: number;
  theirs: number;
  ties: number;
}

/**
 * End of match: result, both innings ball by ball, series score, and what to do next.
 */
export function MatchSummary({
  match,
  myTeamId,
  myLabel,
  oppLabel,
  series,
  online,
  onPlayAgain,
  onBack,
  onHide,
}: {
  match: MatchState;
  myTeamId: 'team_a' | 'team_b';
  myLabel: string;
  oppLabel: string;
  series: SeriesView | null;
  online: boolean;
  onPlayAgain: () => void;
  onBack: () => void;
  onHide: () => void;
}) {
  const [shared, setShared] = useState<'copied' | 'shared' | null>(null);
  // The ball picked in the ball-by-ball strip, to replay its throws.
  const [picked, setPicked] = useState<{ teamId: string; index: number } | null>(null);
  const myTeam = myTeamId === match.teamA.id ? match.teamA : match.teamB;
  const isBaseball = match.mode === 'baseball';
  const winnerId = match.result?.winnerTeamId;
  const isTie = winnerId === 'tie' || winnerId === null || winnerId === undefined;
  const iWon = !isTie && winnerId === myTeamId;

  const innings = [summarizeInnings(match, match.innings1), summarizeInnings(match, match.innings2)].filter(
    (x): x is InningsSummary => x !== null
  );
  const mine = innings.find((i) => i.teamId === myTeamId);
  const theirs = innings.find((i) => i.teamId !== myTeamId);

  // Confetti when the viewing player wins
  useEffect(() => {
    if (!iWon) return;
    const t1 = setTimeout(() => {
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.6 }, colors: ['#a3f23d', '#ffd60a', '#ff6fb5', '#3b82f6', '#ffffff'] });
    }, 1400);
    const t2 = setTimeout(() => {
      confetti({ particleCount: 70, angle: 60, spread: 60, origin: { x: 0.05, y: 0.7 } });
      confetti({ particleCount: 70, angle: 120, spread: 60, origin: { x: 0.95, y: 0.7 } });
    }, 1750);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [iWon]);

  const headline = isTie ? 'MATCH TIED!' : iWon ? 'YOU WON!' : 'YOU LOST!';
  const scoreLine = `${mine?.score ?? 0} - ${theirs?.score ?? 0}`;

  const share = async () => {
    const game = isBaseball ? 'hand baseball' : 'hand cricket';
    const verb = isTie ? `tied with ${oppLabel}` : iWon ? `beat ${oppLabel}` : `lost to ${oppLabel}`;
    const text = `I ${verb} ${scoreLine} at ${game} on ODDOREVE, using my webcam as the umpire.`;
    const url = window.location.origin;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'ODDOREVE', text, url });
        setShared('shared');
      } else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        setShared('copied');
      }
    } catch {
      // The share sheet was closed: nothing to do.
      return;
    }
    setTimeout(() => setShared(null), 2000);
  };

  const tone = iWon ? 'bg-[#a3f23d] text-black' : isTie ? 'bg-[#ffd60a] text-black' : 'bg-[#ff3b30] text-white';

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center p-3 bg-black/65 animate-overlay-in">
      <div className="w-full max-w-md bg-white text-black border-4 border-black shadow-[6px_6px_0_0_#000] max-h-full flex flex-col">
        <div className={`${tone} border-b-4 border-black px-4 pt-3 pb-3 text-center relative flex-shrink-0`}>
          <button
            onClick={onHide}
            className="absolute right-2 top-2 p-1 border-2 border-black bg-white text-black shadow-[1px_1px_0_0_#000]"
            title="Hide to see the field"
            aria-label="Hide result"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-white text-black border-2 border-black font-num text-[10px] font-black uppercase shadow-[2px_2px_0_0_#000]">
            {iWon ? '🏆 VICTORY' : isTie ? '🤝 TIED' : '💀 DEFEAT'}
          </div>
          <h2 className="font-display text-4xl sm:text-5xl leading-none mt-1.5">{headline}</h2>
          <p className="font-num text-sm font-black mt-1">{match.result?.marginText}</p>
          {series && series.mine + series.theirs + series.ties > 1 && (
            <p className="font-num text-[11px] font-black uppercase mt-1 opacity-90">
              Series: you {series.mine} - {series.theirs} {oppLabel}
              {series.ties ? ` (${series.ties} tied)` : ''}
            </p>
          )}
        </div>

        <div className="p-3 space-y-2 overflow-y-auto min-h-0">
          <p className="font-num text-[10px] font-bold uppercase text-black/50">Tap a ball to see both throws</p>
          {innings.map((inn) => {
            const isMine = inn.teamId === myTeamId;
            return (
              <div key={inn.teamId} className={`border-3 border-black p-2 ${isMine ? 'bg-[#fff8d6]' : 'bg-[#ffe3f1]'}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-num text-xs font-black uppercase truncate">
                    {isMine ? `${myLabel} (you)` : oppLabel}
                  </span>
                  <span className="font-display text-2xl leading-none">
                    {inn.score}
                    <span className="font-num text-[11px] font-bold text-black/60 ml-1">({inn.balls} ball{inn.balls === 1 ? '' : 's'})</span>
                  </span>
                </div>
                <div className="flex gap-1.5 font-num text-[10px] font-black uppercase mt-1">
                  <span className="px-1 border border-black bg-[#4dabf7]">{inn.fours} × 4s</span>
                  <span className="px-1 border border-black bg-[#ff6fb5]">{inn.sixes} × {isBaseball ? 'big' : '6s'}</span>
                  <span className="px-1 border border-black bg-[#e5e5e5]">{inn.dots} dots</span>
                </div>
                {inn.events.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {inn.events.map((b, i) => {
                      const active = picked?.teamId === inn.teamId && picked.index === i;
                      return (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setPicked(active ? null : { teamId: inn.teamId, index: i })}
                          aria-pressed={active}
                          aria-label={`Ball ${i + 1}: ${b.description}`}
                          className={`w-5 h-5 flex items-center justify-center font-num text-[10px] font-black border border-black cursor-pointer ${ballChipClass(b)} ${active ? 'outline-2 outline-offset-1 outline-black scale-110' : ''}`}
                        >
                          {ballLabel(b, isBaseball)}
                        </button>
                      );
                    })}
                  </div>
                )}
                {picked?.teamId === inn.teamId && inn.events[picked.index] && (() => {
                  const ball = inn.events[picked.index];
                  const t = throwsForSide(ball, myTeam);
                  return (
                    <p className="mt-1.5 px-1.5 py-1 bg-white border-2 border-black font-num text-[11px] font-black uppercase">
                      Ball {picked.index + 1}: you {t.mine} v {t.theirs} {oppLabel} → {callForBall(ball, isBaseball).headline}
                    </p>
                  );
                })()}
              </div>
            );
          })}
        </div>

        <div className="p-3 pt-0 grid grid-cols-2 sm:grid-cols-3 gap-2 flex-shrink-0">
          <button
            onClick={onPlayAgain}
            className="col-span-2 sm:col-span-1 py-2.5 bg-black text-white border-3 border-black font-display text-sm uppercase shadow-[3px_3px_0_0_#ffd60a] cursor-pointer"
          >
            {online ? 'REMATCH' : 'PLAY AGAIN'}
          </button>
          <button
            onClick={share}
            className="py-2.5 bg-[#ffd60a] border-3 border-black font-display text-sm uppercase shadow-[3px_3px_0_0_#000] cursor-pointer flex items-center justify-center gap-1.5"
          >
            {shared ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
            {shared === 'copied' ? 'COPIED!' : shared === 'shared' ? 'SHARED!' : 'SHARE'}
          </button>
          <button
            onClick={onBack}
            className="py-2.5 bg-white border-3 border-black font-display text-sm uppercase shadow-[3px_3px_0_0_#000] cursor-pointer"
          >
            ← MENU
          </button>
        </div>
      </div>
    </div>
  );
}
