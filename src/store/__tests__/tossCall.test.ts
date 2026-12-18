import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGameStore } from '../useGameStore';

describe('computer toss call', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lets the player call first, then the computer calls the next match', () => {
    const store = useGameStore;
    store.getState().initMatch({ opponentType: 'computer' });
    expect(store.getState().match.toss.callerTeamId).toBe('team_a');
    vi.advanceTimersByTime(5000);
    expect(store.getState().match.phase).toBe('toss_call');

    // One match played: the computer calls this time, on its own.
    store.setState({ series: { teamA: 1, teamB: 0, ties: 0 } });
    store.getState().initMatch({ opponentType: 'computer', keepSeries: true });
    expect(store.getState().match.toss.callerTeamId).toBe('team_b');
    expect(store.getState().match.phase).toBe('toss_call');
    vi.advanceTimersByTime(5000);
    const { match } = store.getState();
    expect(match.phase).toBe('toss_throw');
    expect(match.toss.callerTeamId).toBe('team_b');
    expect(['odd', 'even']).toContain(match.toss.call);
  });

  it('does not call for a match that was replaced before the delay ran out', () => {
    const store = useGameStore;
    store.setState({ series: { teamA: 1, teamB: 0, ties: 0 } });
    store.getState().initMatch({ opponentType: 'computer', keepSeries: true });
    store.getState().initMatch({ opponentType: 'computer' }); // back to the menu and a fresh game
    vi.advanceTimersByTime(5000);
    expect(store.getState().match.phase).toBe('toss_call');
    expect(store.getState().match.toss.callerTeamId).toBe('team_a');
  });
});
