'use client';

import React from 'react';
import { X } from 'lucide-react';
import { ThrowValue } from '@/engine/types';

interface KeyboardFallbackProps {
  onThrow: (val: ThrowValue) => void;
  onClose?: () => void;
  disabled?: boolean;
  selectedThrow?: ThrowValue | null;
}

const THROWS: { val: ThrowValue; emoji: string }[] = [
  { val: 0, emoji: '✊' },
  { val: 1, emoji: '☝️' },
  { val: 2, emoji: '✌️' },
  { val: 3, emoji: '🤟' },
  { val: 4, emoji: '🖖' },
  { val: 5, emoji: '🖐️' },
  { val: 6, emoji: '👍' },
];

/**
 * Touch keypad docked under the arena. Tap (or press 0-6) to lock a throw for this ball;
 * it is thrown when the countdown says THROW.
 */
export function KeyboardFallback({ onThrow, onClose, disabled = false, selectedThrow = null }: KeyboardFallbackProps) {
  return (
    <div className="w-full bg-white text-black border-3 border-black shadow-[3px_3px_0_0_#000] p-1.5 flex items-center gap-2 flex-shrink-0">
      <div className="hidden sm:flex flex-col w-24 flex-shrink-0 font-num text-[10px] font-black uppercase leading-tight">
        <span>Keypad</span>
        <span className="text-black/60 normal-case font-bold">Tap or press 0-6 before THROW</span>
      </div>
      <div className="grid grid-cols-7 gap-1 sm:gap-1.5 flex-1">
        {THROWS.map(({ val, emoji }) => (
          <button
            key={val}
            type="button"
            disabled={disabled}
            onClick={() => onThrow(val)}
            aria-label={`Throw ${val}`}
            aria-pressed={selectedThrow === val}
            className={`flex flex-col items-center justify-center py-1 border-2 border-black font-num transition-transform cursor-pointer shadow-[2px_2px_0_0_#000] ${
              selectedThrow === val ? 'bg-[#a3f23d] -translate-y-0.5' : 'bg-[#f5f0e1] hover:bg-[#ffd60a]'
            } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
          >
            <span className="text-base sm:text-lg leading-tight">{emoji}</span>
            <span className="text-xs font-black leading-tight">{val}</span>
          </button>
        ))}
      </div>
      {onClose && (
        <button onClick={onClose} aria-label="Hide keypad" className="self-start p-0.5 flex-shrink-0">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
