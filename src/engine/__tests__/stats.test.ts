import { describe, it, expect } from 'vitest';
import { createInitialMatch, setTossCall, resolveTossThrows, selectTossChoice, playBall, startInnings2 } from '../match';
import { throwsForSide, summarizeInnings, chaseLine } from '../stats';

// The match from the bug report: you bat first and are out on ball 1,
// then the computer hits 4 against your 1 and wins.
function reportedMatch() {
  let m = createInitialMatch({ teamAName: 'You', teamBName: 'Computer' });
  m = setTossCall(m, 'team_a', 'odd');
  m = resolveTossThrows(m, 1, 2); // 3 = odd, you win the toss
  m = selectTossChoice(m, 'bat');
  m = playBall(m, 2, 2).nextState; // you are out
  m = startInnings2(m);
  const { nextState, event } = playBall(m, 1, 4); // you bowl 1, computer bats 4
  return { match: nextState, event };
}

describe('throws shown to each side', () => {
  it("shows the computer's own throw (4) at the end of the match, not yours", () => {
    const { match, event } = reportedMatch();
    expect(match.phase).toBe('match_over');
    expect(match.result?.winnerTeamId).toBe('team_b');
    const view = throwsForSide(event, match.teamA);
    expect(view.sideBatted).toBe(false);
    expect(view.mine).toBe(1);
    expect(view.theirs).toBe(4);
    expect(throwsForSide(event, match.teamB)).toMatchObject({ sideBatted: true, mine: 4, theirs: 1 });
  });

  it('summarizes both innings', () => {
    const { match } = reportedMatch();
    expect(summarizeInnings(match, match.innings1)).toMatchObject({ teamId: 'team_a', score: 0, balls: 1, wickets: 1 });
    expect(summarizeInnings(match, match.innings2)).toMatchObject({ teamId: 'team_b', score: 4, fours: 1, balls: 1 });
  });

  it('describes the chase', () => {
    let m = createInitialMatch({});
    m = setTossCall(m, 'team_a', 'odd');
    m = resolveTossThrows(m, 1, 2);
    m = selectTossChoice(m, 'bat');
    m = playBall(m, 3, 1).nextState;
    m = playBall(m, 2, 2).nextState; // 3 all out, target 4
    m = startInnings2(m);
    expect(chaseLine(m)).toBe('Need 4 to win');
    m = playBall(m, 1, 3).nextState; // team b bats 3
    expect(chaseLine(m)).toBe('Scores level - 1 run to win');
  });
});
