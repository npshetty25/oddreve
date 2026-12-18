'use client';

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useGameStore } from '@/store/useGameStore';
import { useTheme } from '@/store/useTheme';
import { usePlayerProfile } from '@/store/usePlayerProfile';
import { Scoreboard } from '@/components/Scoreboard';
import { CommentaryCard } from '@/components/CommentaryCard';
import { BallReveal } from '@/components/BallReveal';
import { InningsBreak } from '@/components/InningsBreak';
import { MatchSummary, SeriesView } from '@/components/MatchSummary';
import { ServerRoom } from '@/multiplayer/roomTypes';
import { WebcamHandTracker, WebcamHandTrackerHandle } from '@/components/WebcamHandTracker';
import { hostRoom, joinRoom, P2PHandlers, P2PSession } from '@/multiplayer/p2p';
import { KeyboardFallback } from '@/components/KeyboardFallback';
import { GameMode, GameFormat, ThrowValue, TossCall, TossChoice } from '@/engine/types';
import { ballChipClass, ballLabel, inningsOfTeam, summarizeInnings, throwsForSide } from '@/engine/stats';
import { THROW_CAPTURE_MS } from '@/vision/capture';
import { preloadHandLandmarker } from '@/vision/handLandmarker';
import { sfx, unlockAudio, useMuted } from '@/lib/sfx';
import {
  HelpCircle,
  X,
  Users,
  Bot,
  ChevronRight,
  Keyboard,
  Copy,
  Check,
  Loader2,
  Share2,
  Volume2,
  VolumeX,
} from 'lucide-react';

/* =========================================== */
/* Screen Flow: 'landing' -> 'setup' -> 'playing' */
/* =========================================== */
type AppScreen = 'landing' | 'setup' | 'playing';
type OpponentChoice = 'friend' | 'computer';

/** A player not heard from for this long is shown as away. */
const DISCONNECT_AFTER_MS = 8000;
/** Pause after a ball result before the next 3-2-1 begins */
const RESULT_PAUSE_MS = 2500;
/** Pause before the very first countdown of a phase */
const PHASE_PAUSE_MS = 1200;
/** The innings-break card appears after the last ball has been shown (matches .animate-overlay-in) */
const OVERLAY_DELAY_MS = 1400;
/** How long the innings break lasts before the second innings starts by itself */
const INNINGS_BREAK_MS = 8000;
const KEYPAD_KEY = 'oddoreve-keypad';

/** Remembers this tab's player id per room, so a refresh or dropped connection can rejoin the same seat. */
function roomPlayerId(code: string): string {
  const key = `oddoreve-room-${code}`;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return saved;
    const id = `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}

export default function Home() {
  const {
    match,
    opponentType,
    lastBallEvent,
    pendingThrows,
    ballCycle,
    botLevel,
    series,
    setBotLevel,
    loadBotLevel,
    setOpponentType,
    callToss,
    chooseToss,
    setPlayerThrow,
    startSecondInnings,
    resetMatch,
    initMatch,
  } = useGameStore();

  const { toggleTheme } = useTheme();
  const [muted, toggleMute] = useMuted();
  const { profile, initProfile, createProfile, updateName, recordGame } = usePlayerProfile();

  const [screen, setScreen] = useState<AppScreen>('landing');
  const [opponentChoice, setOpponentChoice] = useState<OpponentChoice | null>(null);
  const [showHowToPlay, setShowHowToPlay] = useState(false);
  const [playerName, setPlayerName] = useState('');
  const [showNameModal, setShowNameModal] = useState(false);
  const [showTouchKeyboard, setShowTouchKeyboard] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  /** The match result the player hid to look at the field (shown again with RESULT). */
  const [hiddenResultKey, setHiddenResultKey] = useState<string | null>(null);

  // Online (peer-to-peer) state
  const [activeRoom, setActiveRoom] = useState<ServerRoom | null>(null);
  const [myMultiplayerId, setMyMultiplayerId] = useState<string>('');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [isJoiningRoom, setIsJoiningRoom] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [roomNotice, setRoomNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [disconnectedNames, setDisconnectedNames] = useState<string[]>([]);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  /** "3" | "2" | "1" | "THROW" for the ball (cycle) whose countdown is running */
  const [countdown, setCountdown] = useState<{ cycle: number; label: string } | null>(null);
  /** Value locked for a ball (keypad or camera capture), tied to that ball's cycle */
  const [locked, setLocked] = useState<{ cycle: number; value: ThrowValue } | null>(null);
  /** Sightscreen: the opponent's video is hidden from the 3-2-1 until that ball is resolved. */
  const [shutterCycle, setShutterCycle] = useState<number | null>(null);
  /** This browser's part in the online room: the host runs the match, guests follow it. */
  const [sessionRole, setSessionRole] = useState<'host' | 'guest' | null>(null);

  const sessionRef = useRef<P2PSession | null>(null);
  const trackerRef = useRef<WebcamHandTrackerHandle | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const lastVersionRef = useRef(0);
  const playerIdRef = useRef('');
  const manualThrowRef = useRef<{ cycle: number; value: ThrowValue } | null>(null);
  const countdownTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const reballSeenRef = useRef(0);
  const reballNoticeRef = useRef(0);
  /** Room code from an invite link, waiting for the player to enter a name */
  const pendingRoomCodeRef = useRef<string | null>(null);
  /** The invite link is followed once, even when React runs mount effects twice (dev mode). */
  const inviteHandledRef = useRef(false);
  /** A room is being created or joined; ignores repeat clicks until it settles. */
  const connectingRef = useRef(false);
  /** Bumped by BACK, so a join that finishes after the player left is closed again. */
  const connectGenRef = useRef(0);
  /** performance.now() when THROW appeared for the current ball */
  const throwAtRef = useRef(0);
  /** Latest versions of callbacks used from timers and peer-to-peer events */
  const runCountdownRef = useRef<(cycle: number, leadMs: number) => void>(() => {});
  const leaveRoomLocallyRef = useRef<() => void>(() => {});

  /* ---------- peer-to-peer room plumbing ---------- */

  const flashNotice = useCallback((text: string, ms = 3000) => {
    setRoomNotice(text);
    setTimeout(() => setRoomNotice((cur) => (cur === text ? null : cur)), ms);
  }, []);

  // Push a room snapshot into local React/zustand state (only when it actually changed).
  const applyRoom = useCallback((room: ServerRoom, serverTime?: number) => {
    if (serverTime) {
      const gone = room.players
        .filter((p) => p.id !== playerIdRef.current && serverTime - p.lastSeen > DISCONNECT_AFTER_MS)
        .map((p) => p.name);
      setDisconnectedNames((prev) =>
        prev.length === gone.length && prev.every((n, i) => n === gone[i]) ? prev : gone
      );
    }
    if (room.version === lastVersionRef.current) return;
    const firstSnapshot = lastVersionRef.current === 0;
    lastVersionRef.current = room.version;
    setActiveRoom(room);

    // Tell everyone when a ball was voided (but not about old re-balls when first joining).
    const reball = room.reball;
    if (reball && reball.count > reballNoticeRef.current) {
      reballNoticeRef.current = reball.count;
      if (!firstSnapshot) {
        flashNotice(
          reball.reason === 'rejoin'
            ? `${reball.by} reconnected - this ball is thrown again`
            : `RE-BALL! No hand seen from ${reball.by}. Keep your hand in the frame (or use keys 0-6).`,
          3500
        );
      }
    }
    if (room.match) {
      useGameStore.setState({
        match: room.match,
        lastBallEvent: room.lastEvent,
        ballCycle: room.ballCycle,
        pendingThrows: room.pendingThrows,
        opponentType: 'human',
      });
    }
  }, [flashNotice]);

  // Cancels pending countdown timers. The label, sightscreen and lock belong to one ball
  // (cycle), so they disappear by themselves when the next ball starts.
  const stopCountdown = useCallback(() => {
    countdownTimersRef.current.forEach(clearTimeout);
    countdownTimersRef.current = [];
  }, []);

  /** Forget everything shown for the current ball (new game, leaving a room). */
  const clearBallUi = useCallback(() => {
    stopCountdown();
    setCountdown(null);
    setShutterCycle(null);
    setLocked(null);
    setHiddenResultKey(null);
  }, [stopCountdown]);

  // Latest values for timers/handlers that outlive a render
  const liveRef = useRef({
    cycle: 0,
    phase: match.phase,
    iAmActive: true,
    myThrowReady: false,
    online: false,
  });

  const submitThrow = useCallback(
    (value: ThrowValue, cycle: number) => {
      const live = liveRef.current;
      if (live.online) {
        sessionRef.current?.send({
          action: live.phase === 'toss_throw' ? 'toss_throw' : 'throw',
          value,
          cycle,
        } as never);
      } else {
        setPlayerThrow('team_a', value);
      }
    },
    [setPlayerThrow]
  );

  // The synchronized 3 - 2 - 1 - THROW!. The hand is read in a short window around THROW
  // (see vision/capture.ts), or the keypad value locked for this ball is used.
  const runCountdown = useCallback(
    (cycle: number, leadMs: number) => {
      stopCountdown();
      const at = (ms: number, fn: () => void) => countdownTimersRef.current.push(setTimeout(fn, Math.max(0, ms)));
      at(leadMs, () => {
        setCountdown({ cycle, label: '3' });
        setShutterCycle(cycle);
        sfx.tick();
      });
      at(leadMs + 1000, () => {
        setCountdown({ cycle, label: '2' });
        sfx.tick();
      });
      at(leadMs + 2000, () => {
        setCountdown({ cycle, label: '1' });
        sfx.tick();
      });
      at(leadMs + 3000, () => {
        throwAtRef.current = performance.now();
        setCountdown({ cycle, label: 'THROW' });
        sfx.go();
      });
      at(leadMs + 3000 + THROW_CAPTURE_MS, () => {
        setCountdown(null);
        const live = liveRef.current;
        if (live.cycle !== cycle || !live.iAmActive || live.myThrowReady) return;
        const manual = manualThrowRef.current;
        const value =
          manual && manual.cycle === cycle
            ? manual.value
            : trackerRef.current?.captureThrow(throwAtRef.current) ?? null;
        if (value === null) {
          // No hand seen at all: the ball is void for everyone and is thrown again (re-ball).
          if (live.online) {
            sessionRef.current?.send({ action: 'reball', cycle, reason: 'no_hand' } as never);
          } else {
            flashNotice('RE-BALL! No hand seen. Keep your hand in the frame, or press 0-6 to use the keypad.', 3500);
            runCountdownRef.current(cycle, 1200);
          }
          return;
        }
        setLocked({ cycle, value });
        if (!manual || manual.cycle !== cycle) sfx.lock();
        submitThrow(value, cycle);
      });
    },
    [stopCountdown, submitThrow, flashNotice]
  );
  useEffect(() => {
    runCountdownRef.current = runCountdown;
  }, [runCountdown]);

  const leaveRoomLocally = useCallback(() => {
    sessionRef.current?.close();
    sessionRef.current = null;
    playerIdRef.current = '';
    lastVersionRef.current = 0;
    reballSeenRef.current = 0;
    reballNoticeRef.current = 0;
    clearBallUi();
    setActiveRoom(null);
    setMyMultiplayerId('');
    setDisconnectedNames([]);
    setRemoteStream(null);
    setSessionRole(null);
  }, [clearBallUi]);

  const [p2pHandlers] = useState<P2PHandlers>(() => ({
    onRoom: (room, serverTime) => applyRoom(room, serverTime),
    onCountdown: (cycle, leadMs) => runCountdownRef.current(cycle, leadMs),
    onRemoteStream: (s) => setRemoteStream(s),
    onError: (message, fatal) => {
      if (fatal) {
        leaveRoomLocallyRef.current();
        resetMatch();
        setScreen('landing');
        setJoinError(message);
      } else {
        flashNotice(message, 3500);
      }
    },
    onNotice: (message) => flashNotice(message, 3500),
  }));
  useEffect(() => {
    leaveRoomLocallyRef.current = leaveRoomLocally;
  }, [leaveRoomLocally]);

  const handleLocalStream = useCallback((stream: MediaStream | null) => {
    localStreamRef.current = stream;
    sessionRef.current?.setLocalStream(stream);
  }, []);

  // Tidy up the connection if the page is closed
  useEffect(() => {
    const onUnload = () => sessionRef.current?.close();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // Browsers only play sound after a tap or key press.
  useEffect(() => {
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    return () => {
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
  }, []);

  /* ---------- derived view-model ---------- */

  const myPlayer = activeRoom?.players.find((p) => p.id === myMultiplayerId);
  const myTeamId: 'team_a' | 'team_b' = myPlayer?.teamId ?? 'team_a';
  const mySlot = myPlayer?.slot ?? 0;
  const myTeam = myTeamId === 'team_a' ? match.teamA : match.teamB;
  const oppTeam = myTeamId === 'team_a' ? match.teamB : match.teamA;
  const myKey = myTeamId === 'team_a' ? 'teamA' : 'teamB';
  const oppKey = myTeamId === 'team_a' ? 'teamB' : 'teamA';

  const currentInnings = match.phase === 'innings2' ? match.innings2 : match.innings1;
  const isBaseball = match.mode === 'baseball';
  const is2v2 = match.format === '2v2';
  const isInnings = match.phase === 'innings1' || match.phase === 'innings2';
  const resultKey = match.phase === 'match_over' ? `${match.ballHistory.length}:${match.result?.marginText ?? ''}` : null;

  // Record the game in the profile once when the match ends, with a win/lose sound.
  const recordedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!resultKey || !match.result) {
      recordedKeyRef.current = null;
      return;
    }
    if (recordedKeyRef.current === resultKey) return;
    recordedKeyRef.current = resultKey;
    const won = match.result.winnerTeamId === myTeam.id;
    const tie = match.result.winnerTeamId === 'tie' || match.result.winnerTeamId === null;
    const mine = summarizeInnings(match, inningsOfTeam(match, myTeam.id));
    recordGame({ won, runs: mine?.score ?? 0, sixes: mine?.sixes ?? 0 });
    if (won) sfx.win();
    else if (!tie) sfx.lose();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultKey, myTeam.id]);

  // A sound for each ball result (once per ball).
  const ballSoundKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!lastBallEvent) return;
    const key = `${lastBallEvent.innings}:${lastBallEvent.ballNumber}:${match.ballHistory.length}`;
    if (ballSoundKeyRef.current === key) return;
    ballSoundKeyRef.current = key;
    if (lastBallEvent.isOut) sfx.out();
    else if (lastBallEvent.isStrike) sfx.strike();
    else sfx.runs(lastBallEvent.runsScored);
  }, [lastBallEvent, match.ballHistory.length]);

  const playerName2 = (id?: string) =>
    [...match.teamA.players, ...match.teamB.players].find((p) => p.id === id)?.name;

  const myName = activeRoom
    ? myPlayer?.name || 'YOU'
    : match.teamA.name === 'Team A'
    ? 'YOU'
    : match.teamA.name;
  const oppName = activeRoom
    ? is2v2
      ? oppTeam.name
      : oppTeam.players[0]?.name || oppTeam.name
    : match.teamB.name;

  const myTeamBatting = currentInnings?.battingTeamId === myTeam.id;
  const myIsBatting = myTeamBatting;
  const oppIsBatting = !myTeamBatting && isInnings;

  // Which slot of a team throws right now (2v2 rotates batters/bowlers; toss uses captains)
  const activeSlotOf = (team: typeof match.teamA): number => {
    if (!is2v2 || !isInnings || !currentInnings) return 0;
    const id =
      currentInnings.battingTeamId === team.id ? currentInnings.activeBatterId : currentInnings.activeBowlerId;
    return Math.max(0, team.players.findIndex((p) => p.id === id));
  };
  const iAmActive = !activeRoom || !is2v2 || activeSlotOf(myTeam) === mySlot;
  const isCaptain = !activeRoom || !is2v2 || mySlot === 0;

  const myThrowReady = pendingThrows[myKey] !== null;
  const oppThrowReady = pendingThrows[oppKey] !== null;
  const lockedValue = locked && locked.cycle === ballCycle ? locked.value : null;
  const countdownLabel = countdown && countdown.cycle === ballCycle ? countdown.label : null;
  const shutterDown = shutterCycle === ballCycle;
  // Between balls (result on screen, next countdown not started yet)
  const showNextBall = isInnings && Boolean(lastBallEvent) && !countdownLabel && lockedValue === null;

  // Whose side batted on the last ball (from the ball itself, so it is right after innings change too)
  const lastThrows = lastBallEvent ? throwsForSide(lastBallEvent, myTeam) : null;
  const lastIBatted = lastThrows?.sideBatted ?? false;
  // The opponent's last throw. Hidden while the next ball is being thrown.
  const oppDisplayedThrow = lastThrows && !shutterDown ? lastThrows.theirs : null;

  // Big result card right after a ball: until the next countdown starts, and not again after a re-ball.
  const cycleIsReball = activeRoom?.reball?.cycle !== undefined && activeRoom.reball.cycle === ballCycle;
  const showReveal =
    Boolean(lastBallEvent) &&
    !cycleIsReball &&
    shutterCycle !== ballCycle &&
    (isInnings ? !countdownLabel : match.phase === 'innings_break' || match.phase === 'match_over');

  const seriesSource = activeRoom ? activeRoom.series : opponentType === 'computer' ? series : null;
  const seriesView: SeriesView | null = seriesSource
    ? {
        mine: myTeamId === 'team_a' ? seriesSource.teamA : seriesSource.teamB,
        theirs: myTeamId === 'team_a' ? seriesSource.teamB : seriesSource.teamA,
        ties: seriesSource.ties,
      }
    : null;

  useLayoutEffect(() => {
    liveRef.current = {
      cycle: ballCycle,
      phase: match.phase,
      iAmActive,
      myThrowReady,
      online: Boolean(activeRoom),
    };
  });

  // Each new ball (or toss throw) -> clear any keypad lock and schedule the next 3-2-1.
  // Local games run it directly; in online games the host decides and tells everyone.
  useEffect(() => {
    manualThrowRef.current = null;
    stopCountdown();
    if (screen !== 'playing') return;
    if (match.phase !== 'toss_throw' && match.phase !== 'innings1' && match.phase !== 'innings2') return;
    if (activeRoom && (activeRoom.stage !== 'playing' || sessionRole !== 'host')) return;

    const cycle = ballCycle;
    const wasReball = (activeRoom?.reball?.count ?? 0) !== reballSeenRef.current;
    reballSeenRef.current = activeRoom?.reball?.count ?? 0;
    const pause =
      !wasReball && lastBallEvent && (match.phase === 'innings1' || match.phase === 'innings2')
        ? RESULT_PAUSE_MS
        : PHASE_PAUSE_MS;
    const id = setTimeout(() => {
      if (liveRef.current.cycle !== cycle) return;
      if (activeRoom && sessionRef.current) {
        const lead = sessionRef.current.startCountdown(cycle);
        runCountdownRef.current(cycle, lead);
      } else {
        runCountdownRef.current(cycle, 700);
      }
    }, pause);
    return () => clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ballCycle, match.phase, screen, activeRoom?.stage, sessionRole]);

  // The second innings starts by itself after the break (online the host starts it for everyone).
  useEffect(() => {
    if (screen !== 'playing' || match.phase !== 'innings_break') return;
    if (activeRoom && sessionRole !== 'host') return;
    const id = setTimeout(() => {
      if (liveRef.current.online) sessionRef.current?.send({ action: 'start_innings_2' } as never);
      else useGameStore.getState().startSecondInnings();
    }, OVERLAY_DELAY_MS + INNINGS_BREAK_MS);
    return () => clearTimeout(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, match.phase, activeRoom?.stage, sessionRole]);

  // Warm up the hand model while players pick a mode or wait in the lobby.
  useEffect(() => {
    if (screen !== 'landing') preloadHandLandmarker();
  }, [screen]);

  // Copy shareable link
  const handleCopyInviteLink = () => {
    if (!activeRoom) return;
    const shareUrl = `${window.location.origin}?room=${activeRoom.code}`;
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    };
    if (!navigator.clipboard) {
      flashNotice(`Copy this link: ${shareUrl}`, 8000);
      return;
    }
    navigator.clipboard.writeText(shareUrl).then(done, () => flashNotice(`Copy this link: ${shareUrl}`, 8000));
  };

  // Phone share sheet when there is one, otherwise copy the link
  const handleShareInvite = async () => {
    if (!activeRoom) return;
    const url = `${window.location.origin}?room=${activeRoom.code}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'ODDOREVE',
          text: `Play hand cricket with me! Room ${activeRoom.code.toUpperCase()}`,
          url,
        });
      } catch {}
      return;
    }
    handleCopyInviteLink();
  };

  /* ---------- handlers (local or online) ---------- */

  // Keypad: lock a value for this ball; it is submitted when the countdown ends.
  const handlePlayerThrow = (val: ThrowValue) => {
    if (!iAmActive || myThrowReady) return;
    if (!isInnings && match.phase !== 'toss_throw' && match.phase !== 'toss_call') return;
    manualThrowRef.current = { cycle: ballCycle, value: val };
    setLocked({ cycle: ballCycle, value: val });
    sfx.lock();
  };
  const handlePlayerThrowRef = useRef(handlePlayerThrow);
  useEffect(() => {
    handlePlayerThrowRef.current = handlePlayerThrow;
  });

  // Keyboard shortcuts: 0-6 lock a throw for the current ball (same as the touch keypad).
  useEffect(() => {
    if (screen !== 'playing') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (!/^[0-6]$/.test(e.key)) return;
      handlePlayerThrowRef.current(Number(e.key) as ThrowValue);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screen]);

  const toggleKeypad = () => {
    const next = !showTouchKeyboard;
    setShowTouchKeyboard(next);
    try {
      localStorage.setItem(KEYPAD_KEY, next ? '1' : '0');
    } catch {}
  };

  const handleCallToss = (callerTeamId: string, call: TossCall) => {
    if (activeRoom) sessionRef.current?.send({ action: 'toss_call', call } as never);
    else callToss(callerTeamId, call);
  };

  const handleChooseToss = (choice: TossChoice) => {
    if (activeRoom) sessionRef.current?.send({ action: 'toss_choice', choice } as never);
    else chooseToss(choice);
  };

  const handleStartSecondInnings = () => {
    if (activeRoom) sessionRef.current?.send({ action: 'start_innings_2' } as never);
    else startSecondInnings();
  };

  const handlePlayAgain = () => {
    if (activeRoom) {
      setHiddenResultKey(null);
      sessionRef.current?.send({ action: 'reset' } as never);
    } else {
      clearBallUi();
      initMatch({
        mode: match.mode,
        format: match.format,
        opponentType,
        teamAName: match.teamA.name,
        teamBName: match.teamB.name,
        keepSeries: true,
      });
    }
  };

  const handleStartRoomMatch = () => sessionRef.current?.send({ action: 'start' } as never);

  // Start Offline / Computer Game
  function handleStartComputerGame(mode: GameMode, format: GameFormat) {
    const name = playerName.trim() || profile?.name || 'You';
    if (!profile) {
      createProfile(name);
    }
    clearBallUi();
    setOpponentType('computer');
    initMatch({
      mode,
      format,
      teamAName: name,
      teamBName: 'Computer',
      opponentType: 'computer',
    });
    setScreen('playing');
  }

  // Host a room (this browser becomes the room) and wait for friends in the lobby
  async function handleCreateFriendRoom(mode: GameMode, format: GameFormat) {
    if (connectingRef.current) return;
    const name = playerName.trim() || profile?.name || 'You';
    if (!profile) {
      createProfile(name);
    }
    setJoinError(null);
    setIsJoiningRoom(true);
    connectingRef.current = true;
    const gen = connectGenRef.current;
    try {
      lastVersionRef.current = 0;
      const session = await hostRoom({ playerName: name, mode, format }, p2pHandlers);
      if (gen !== connectGenRef.current) {
        session.close();
        return;
      }
      sessionRef.current = session;
      playerIdRef.current = session.playerId;
      session.setLocalStream(localStreamRef.current);
      setSessionRole('host');
      setMyMultiplayerId(session.playerId);
      setOpponentType('human');
      setScreen('playing');
    } catch (err) {
      if (gen === connectGenRef.current) {
        setJoinError(err instanceof Error ? err.message : 'Could not create the room');
      }
    } finally {
      connectingRef.current = false;
      setIsJoiningRoom(false);
    }
  }

  // Join a friend's room by code
  async function handleJoinFriendMatch(code: string, nameOverride?: string) {
    if (connectingRef.current) return;
    const trimmed = code.trim().toLowerCase();
    if (!trimmed) {
      setJoinError('Please enter a room code');
      return;
    }
    setIsJoiningRoom(true);
    setJoinError(null);
    connectingRef.current = true;
    const gen = connectGenRef.current;
    const name = nameOverride || playerName.trim() || profile?.name || 'Friend';
    try {
      lastVersionRef.current = 0;
      const playerId = roomPlayerId(trimmed);
      playerIdRef.current = playerId;
      const session = await joinRoom({ code: trimmed, playerName: name, playerId }, p2pHandlers);
      if (gen !== connectGenRef.current) {
        session.close();
        return;
      }
      sessionRef.current = session;
      session.setLocalStream(localStreamRef.current);
      setSessionRole('guest');
      setMyMultiplayerId(session.playerId);
      setOpponentType('human');
      setScreen('playing');
    } catch (err) {
      if (gen !== connectGenRef.current) return;
      playerIdRef.current = '';
      lastVersionRef.current = 0;
      setActiveRoom(null);
      setJoinError(err instanceof Error ? err.message : 'Failed to join room');
      setOpponentChoice('friend');
      setScreen((s) => (s === 'landing' ? 'setup' : s));
    } finally {
      connectingRef.current = false;
      setIsJoiningRoom(false);
    }
  }

  function handleBackToLanding() {
    connectGenRef.current += 1;
    setConfirmLeave(false);
    leaveRoomLocally();
    resetMatch();
    setScreen('landing');
    setOpponentChoice(null);
    setJoinError(null);
    try {
      if (window.location.search) window.history.replaceState({}, '', window.location.pathname);
    } catch {}
  }

  // On load: read the saved profile and settings, then follow an invite link (?room=code).
  // All of these live in browser storage/URL, which only exist after hydration.
  useEffect(() => {
    initProfile();
    loadBotLevel();
    /* eslint-disable react-hooks/set-state-in-effect -- one-time setup from browser storage and the invite link */
    try {
      if (localStorage.getItem(KEYPAD_KEY) === '1') setShowTouchKeyboard(true);
    } catch {}
    if (inviteHandledRef.current) return;
    inviteHandledRef.current = true;
    const code = new URLSearchParams(window.location.search).get('room')?.trim().toLowerCase();
    if (!code) return;
    const p = usePlayerProfile.getState().profile;
    if (p) {
      handleJoinFriendMatch(code, p.name);
      return;
    }
    // Need a name first; saving the name modal continues the join.
    pendingRoomCodeRef.current = code;
    setOpponentChoice('friend');
    setShowNameModal(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving a match in progress asks first (online it ends the game for the others).
  const matchInProgress = activeRoom
    ? activeRoom.stage === 'playing'
    : match.ballHistory.length > 0 && match.phase !== 'match_over';
  const requestLeave = () => {
    if (matchInProgress) setConfirmLeave(true);
    else handleBackToLanding();
  };

  // ===================== LANDING PAGE =====================
  if (screen === 'landing') {
    const stats = profile
      ? [
          { label: 'Played', value: profile.gamesPlayed },
          { label: 'Won', value: profile.gamesWon },
          { label: 'Best', value: profile.highScore ?? 0 },
          { label: 'Streak', value: `${profile.streak ?? 0}${(profile.streak ?? 0) >= 3 ? '🔥' : ''}` },
        ]
      : null;
    return (
      <div className="min-h-screen flex flex-col bg-[var(--bg-primary)]">
        {/* Top Header */}
        <header className="w-full flex items-center justify-between px-4 sm:px-6 py-2.5 border-b-4 border-black bg-[var(--bg-secondary)] select-none">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-[var(--accent-lime)] border-2 border-black flex items-center justify-center shadow-[2px_2px_0_0_#000]">
              <span className="font-display text-xs text-black">OE</span>
            </div>
            <span className="font-display text-lg tracking-wider text-[var(--text-primary)]">
              ODDOREVE
            </span>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={toggleMute}
              className="w-8 h-8 flex items-center justify-center border-2 border-black bg-[var(--bg-secondary)] text-[var(--text-primary)] shadow-[2px_2px_0_0_#000]"
              aria-label={muted ? 'Turn sound on' : 'Mute sound'}
              title={muted ? 'Sound off' : 'Sound on'}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <button
              onClick={toggleTheme}
              className="theme-toggle"
              aria-label="Toggle dark/light theme"
              title="Toggle theme"
            >
              <div className="theme-toggle-knob" />
            </button>

            <button
              onClick={() => setShowHowToPlay(true)}
              className="nb-btn nb-btn--ghost nb-btn--sm"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">How to Play</span>
            </button>
          </div>
        </header>

        {/* Stadium Hero Area */}
        <main className="flex-1 flex flex-col justify-between">
          <div className="stadium-bg relative flex-1 flex flex-col items-center justify-center px-4 py-8 sm:py-12 min-h-[65vh]">
            {/* Stadium Pitch Markings */}
            <div className="absolute inset-y-0 w-28 sm:w-36 bg-[#d4a373] dark:bg-[#583e26] border-x-4 border-black/30 pointer-events-none opacity-40" />

            {/* Clouds */}
            <svg className="absolute top-8 left-[8%] w-28 h-14 animate-float-slow opacity-80" viewBox="0 0 200 80">
              <ellipse className="cloud" cx="100" cy="50" rx="80" ry="30" />
              <ellipse className="cloud" cx="60" cy="40" rx="50" ry="25" />
              <ellipse className="cloud" cx="140" cy="40" rx="50" ry="25" />
            </svg>
            <svg className="absolute top-16 right-[10%] w-24 h-12 animate-float-delayed opacity-80" viewBox="0 0 200 80">
              <ellipse className="cloud" cx="100" cy="50" rx="70" ry="25" />
              <ellipse className="cloud" cx="55" cy="42" rx="45" ry="20" />
              <ellipse className="cloud" cx="145" cy="42" rx="45" ry="20" />
            </svg>

            {/* Big Pop-Art Title */}
            <div className="relative z-10 text-center animate-slide-up">
              <div className="inline-block mb-3">
                <h1 className="font-display text-5xl sm:text-7xl md:text-8xl tracking-tight leading-none">
                  <span className="bg-white text-black px-3.5 py-1.5 inline-block border-4 border-black shadow-[5px_5px_0_0_#000] -rotate-2">
                    ODD
                  </span>
                  <span className="bg-[var(--accent-pink)] text-black px-3.5 py-1.5 inline-block border-4 border-black shadow-[5px_5px_0_0_#000] rotate-1 -ml-1">
                    OR
                  </span>
                  <span className="bg-[var(--accent-lime)] text-black px-3.5 py-1.5 inline-block border-4 border-black shadow-[5px_5px_0_0_#000] -rotate-1 -ml-1">
                    EVE
                  </span>
                </h1>
              </div>

              <div className="block mt-2">
                <p className="nb-card inline-block bg-[var(--bg-secondary)] px-5 py-2 font-body text-xs sm:text-sm text-[var(--text-primary)] max-w-md mx-auto shadow-[4px_4px_0_0_#000]">
                  Play hand cricket & baseball using your webcam. Real-time umpire with zero arguments!
                </p>
              </div>
            </div>

            {joinError && (
              <div className="relative z-10 mt-6 w-full max-w-sm sm:max-w-md mx-auto p-2 bg-[#ff3b30] text-white border-2 border-black font-num text-xs font-bold shadow-[2px_2px_0_0_#000] flex items-start justify-between gap-2">
                <span>⚠️ {joinError}</span>
                <button onClick={() => setJoinError(null)} aria-label="Dismiss" className="flex-shrink-0">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Main Action Buttons */}
            <div className="relative z-10 mt-8 w-full max-w-sm sm:max-w-md mx-auto space-y-3.5 animate-slide-up" style={{ animationDelay: '0.15s' }}>
              <button
                onClick={() => {
                  setOpponentChoice('friend');
                  if (!profile) {
                    setShowNameModal(true);
                  } else {
                    setScreen('setup');
                  }
                }}
                className="nb-btn nb-btn--yellow w-full text-base sm:text-lg flex items-center justify-between border-4"
              >
                <div className="flex items-center gap-3">
                  <Users className="w-5 h-5" />
                  <span>PLAY A FRIEND</span>
                </div>
                <ChevronRight className="w-5 h-5" />
              </button>

              <button
                onClick={() => {
                  setOpponentChoice('computer');
                  if (!profile) {
                    setShowNameModal(true);
                  } else {
                    setScreen('setup');
                  }
                }}
                className="nb-btn nb-btn--lime w-full text-base sm:text-lg flex items-center justify-between border-4"
              >
                <div className="flex items-center gap-3">
                  <Bot className="w-5 h-5" />
                  <span>PLAY THE COMPUTER</span>
                </div>
                <ChevronRight className="w-5 h-5" />
              </button>
            </div>

            {/* Profile card: name + record */}
            {profile && stats && (
              <div className="relative z-10 mt-5 w-full max-w-sm sm:max-w-md animate-slide-up" style={{ animationDelay: '0.3s' }}>
                <div className="bg-[var(--bg-secondary)] border-3 border-black shadow-[3px_3px_0_0_#000]">
                  <button
                    onClick={() => {
                      setPlayerName(profile.name);
                      setShowNameModal(true);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 border-b-2 border-black cursor-pointer hover:bg-[var(--accent-yellow)] transition-colors text-left"
                    title="Change your name"
                  >
                    <span className="w-2 h-2 rounded-full bg-[var(--accent-lime)] border border-black" />
                    <span className="font-num text-xs font-black text-[var(--text-primary)] flex-1 truncate">{profile.name}</span>
                    <span className="font-num text-[10px] text-[var(--text-muted)] underline">Edit name</span>
                  </button>
                  <div className="grid grid-cols-4 divide-x-2 divide-black">
                    {stats.map((s) => (
                      <div key={s.label} className="px-1 py-1.5 text-center">
                        <div className="font-display text-lg leading-none text-[var(--text-primary)]">{s.value}</div>
                        <div className="font-num text-[9px] uppercase font-bold text-[var(--text-muted)] mt-0.5">{s.label}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Marquee Ticker */}
          <div className="marquee-bar">
            <div className="marquee-content">
              <span>YOUR CAMERA IS THE UMPIRE</span>
              <span>•</span>
              <span>THROW 0 TO 6</span>
              <span>•</span>
              <span>NO SIGN UP</span>
              <span>•</span>
              <span>ODD OR EVEN</span>
              <span>•</span>
              <span>HAND CRICKET & BASEBALL</span>
              <span>•</span>
              <span>YOUR CAMERA IS THE UMPIRE</span>
              <span>•</span>
            </div>
          </div>
        </main>

        {/* Modals */}
        {isJoiningRoom && (
          <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
            <div className="nb-card bg-white p-5 max-w-xs w-full border-4 border-black shadow-[6px_6px_0_0_#000] text-center text-black">
              <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />
              <p className="font-display text-sm">JOINING YOUR FRIEND&apos;S ROOM...</p>
              <p className="font-num text-[10px] text-black/70 mt-1">This can take a few seconds.</p>
            </div>
          </div>
        )}
        {showHowToPlay && <HowToPlayModal onClose={() => setShowHowToPlay(false)} />}
        {showNameModal && (
          <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
            <div className="nb-card bg-white p-5 max-w-sm w-full border-4 border-black shadow-[6px_6px_0_0_#000] animate-bounce-in">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-display text-lg text-black">YOUR PLAYER NAME</h3>
                {profile && (
                  <button onClick={() => setShowNameModal(false)} aria-label="Close" className="text-black">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = playerName.trim() || 'Player';
                  if (profile) updateName(name);
                  const saved = profile ? { ...profile, name } : createProfile(name);
                  setShowNameModal(false);
                  if (pendingRoomCodeRef.current) {
                    const code = pendingRoomCodeRef.current;
                    pendingRoomCodeRef.current = null;
                    handleJoinFriendMatch(code, saved.name);
                  } else if (opponentChoice) {
                    setScreen('setup');
                  }
                }}
              >
                <input
                  type="text"
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder="Enter name"
                  className="w-full border-3 border-black p-2 font-display text-base mb-3 bg-white text-black"
                  maxLength={14}
                  autoFocus
                />
                <button type="submit" className="nb-btn nb-btn--lime w-full text-sm border-3">
                  SAVE & CONTINUE →
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ===================== SETUP SCREEN =====================
  if (screen === 'setup') {
    const vsComputer = opponentChoice === 'computer';
    const modes: { mode: GameMode; format: GameFormat; emoji: string; title: string; text: string; cls: string }[] = [
      { mode: 'cricket', format: '1v1', emoji: '🏏', title: 'CRICKET 1v1', text: 'Classic hand cricket. Same number = OUT!', cls: 'nb-btn--yellow' },
      { mode: 'cricket', format: '2v2', emoji: '🏏', title: 'CRICKET 2v2', text: 'Two batters a side. Both must be out.', cls: 'nb-btn--pink' },
      { mode: 'baseball', format: '1v1', emoji: '⚾', title: 'BASEBALL 1v1', text: 'One apart = strike. 3 strikes = out. Same = double!', cls: 'nb-btn--blue' },
      { mode: 'baseball', format: '2v2', emoji: '⚾', title: 'BASEBALL 2v2', text: 'Baseball rules with two players a side.', cls: 'nb-btn--ghost' },
    ];
    return (
      <div className="min-h-screen flex flex-col bg-[var(--bg-primary)]">
        <header className="w-full flex items-center justify-between px-4 sm:px-6 py-2.5 border-b-4 border-black bg-[var(--bg-secondary)] select-none">
          <button onClick={handleBackToLanding} className="nb-btn nb-btn--ghost nb-btn--sm">
            ← BACK
          </button>
          <span className="font-display text-base tracking-wider text-[var(--text-primary)]">
            ODDOREVE
          </span>
          <button onClick={toggleTheme} className="theme-toggle" aria-label="Toggle theme">
            <div className="theme-toggle-knob" />
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-8">
          <div className="w-full max-w-md animate-slide-up">
            <div className="nb-card bg-[var(--bg-secondary)] overflow-hidden border-4">
              <div className="nb-win-bar">
                <div className="nb-dots"><i /><i /><i /></div>
                <span className="font-num text-xs uppercase font-bold tracking-wider text-[var(--text-secondary)]">
                  {vsComputer ? '🤖 vs Computer' : '👥 vs Friend'} — Select Mode
                </span>
              </div>

              <div className="p-5 sm:p-6 space-y-3">
                <h2 className="font-display text-2xl font-black text-[var(--text-primary)] text-center mb-1">
                  CHOOSE YOUR MODE
                </h2>

                {joinError && (
                  <div className="p-2 bg-[#ff3b30] text-white border-2 border-black font-num text-xs font-bold shadow-[2px_2px_0_0_#000]">
                    ⚠️ {joinError}
                  </div>
                )}

                {/* Computer difficulty */}
                {vsComputer && (
                  <div>
                    <div className="font-num text-[11px] font-black uppercase text-[var(--text-primary)] mb-1">Computer level</div>
                    <div className="grid grid-cols-2 border-3 border-black shadow-[2px_2px_0_0_#000]" role="radiogroup" aria-label="Computer level">
                      {([
                        { level: 'casual', title: 'CASUAL', text: 'Throws at random' },
                        { level: 'pro', title: 'PRO', text: 'Learns your habits' },
                      ] as const).map((o, i) => (
                        <button
                          key={o.level}
                          role="radio"
                          aria-checked={botLevel === o.level}
                          onClick={() => setBotLevel(o.level)}
                          className={`px-3 py-2 text-left cursor-pointer ${i === 0 ? 'border-r-3 border-black' : ''} ${
                            botLevel === o.level ? 'bg-black text-white' : 'bg-white text-black hover:bg-[#ffd60a]'
                          }`}
                        >
                          <div className="font-display text-sm flex items-center gap-1.5">
                            {botLevel === o.level && <Check className="w-3.5 h-3.5" />}
                            {o.title}
                          </div>
                          <div className="font-num text-[10px] opacity-80">{o.text}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {modes.map((m) => (
                  <button
                    key={`${m.mode}-${m.format}`}
                    onClick={() => {
                      if (vsComputer) handleStartComputerGame(m.mode, m.format);
                      else handleCreateFriendRoom(m.mode, m.format);
                    }}
                    className={`nb-btn ${m.cls} w-full text-left flex items-center justify-between border-3`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-2xl">{m.emoji}</span>
                      <div>
                        <div className="text-base font-display">{m.title}</div>
                        <div className="text-[10px] font-num font-normal opacity-80">{m.text}</div>
                      </div>
                    </div>
                    <ChevronRight className="w-5 h-5" />
                  </button>
                ))}

                {!vsComputer && (
                  <p className="font-num text-[10px] text-[var(--text-muted)] text-center">
                    Picking a mode opens a room and gives you a link to send your friend.
                  </p>
                )}

                {/* Join Existing Friend Room Section */}
                {!vsComputer && (
                  <div className="pt-3 border-t-2 border-black/20 space-y-2">
                    <div className="font-num text-xs font-black uppercase text-[var(--text-primary)]">
                      OR JOIN A FRIEND&apos;S ROOM CODE:
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={joinCodeInput}
                        onChange={(e) => setJoinCodeInput(e.target.value.toLowerCase())}
                        onKeyDown={(e) => e.key === 'Enter' && handleJoinFriendMatch(joinCodeInput)}
                        placeholder="e.g. fs9mc"
                        className="flex-1 min-w-0 border-3 border-black p-2 font-mono text-base uppercase bg-white text-black font-bold focus:outline-none shadow-[2px_2px_0_0_#000] text-center"
                        maxLength={8}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                      />
                      <button
                        onClick={() => handleJoinFriendMatch(joinCodeInput)}
                        disabled={isJoiningRoom}
                        className="px-4 py-2 bg-[#a3f23d] text-black border-3 border-black font-display text-xs font-black uppercase shadow-[2px_2px_0_0_#000] cursor-pointer disabled:opacity-50"
                      >
                        {isJoiningRoom ? 'JOINING...' : 'JOIN →'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ===================== ROOM LOBBY (online, before the match starts) =====================
  if (activeRoom && activeRoom.stage === 'lobby') {
    return (
      <RoomLobby
        room={activeRoom}
        myPlayerId={myMultiplayerId}
        copied={copied}
        notice={roomNotice}
        disconnectedNames={disconnectedNames}
        remoteStream={remoteStream}
        onStream={handleLocalStream}
        onCopy={handleCopyInviteLink}
        onShare={handleShareInvite}
        onStart={handleStartRoomMatch}
        onLeave={handleBackToLanding}
      />
    );
  }

  // ===================== PLAYING / GAME SCREEN =====================
  // The whole screen fits the viewport: the arena takes whatever height is left.
  const stripInnings = match.innings2 && match.phase !== 'innings1' ? match.innings2 : match.innings1;
  const stripEvents = stripInnings.events;
  const roleWord = isBaseball ? 'PITCH' : 'BOWL';
  const showSummary = match.phase === 'match_over' && resultKey !== hiddenResultKey;

  const myTracker = (
    <WebcamHandTracker
      ref={trackerRef}
      playerLabel={myName}
      countdownLabel={countdownLabel}
      lockedValue={lockedValue}
      showNextBall={showNextBall}
      hint={isInnings && !iAmActive ? 'Not your ball - cheer on your teammate' : null}
      onStream={handleLocalStream}
    />
  );

  return (
    <div className="h-dvh overflow-hidden flex flex-col bg-[#0e131a] relative select-none">
      {/* Stadium Pitch down the center */}
      <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-full max-w-5xl bg-[#d4a373] dark:bg-[#583e26] border-x-4 border-black pointer-events-none z-0">
        {match.mode === 'cricket' ? (
          <>
            <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 flex items-center gap-1.5 opacity-60">
              <div className="w-1.5 h-5 bg-black dark:bg-white rounded-t-sm" />
              <div className="w-1.5 h-5 bg-black dark:bg-white rounded-t-sm" />
              <div className="w-1.5 h-5 bg-black dark:bg-white rounded-t-sm" />
            </div>
            <div className="absolute bottom-7 left-0 right-0 h-1 bg-white/60" />
          </>
        ) : (
          <>
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-2.5 bg-white border-2 border-black shadow-[1px_1px_0_#000]" />
            <div className="absolute top-6 left-1/4 bottom-6 w-0.5 bg-white/40 -rotate-12" />
            <div className="absolute top-6 right-1/4 bottom-6 w-0.5 bg-white/40 rotate-12" />
          </>
        )}
      </div>

      {/* Top bar */}
      <header className="relative z-10 flex-shrink-0 w-full max-w-5xl mx-auto px-1.5 sm:px-2.5 pt-1.5 sm:pt-2 flex items-center gap-1.5 sm:gap-2">
        <div className="flex items-center gap-1.5 px-2 py-0.5 bg-[var(--accent-lime)] border-2 border-black font-num text-[11px] font-black text-black shadow-[2px_2px_0_0_#000] whitespace-nowrap">
          <span>{isBaseball ? '⚾' : '🏏'}</span>
          <span className="hidden sm:inline">{isBaseball ? 'BASEBALL' : 'HAND CRICKET'}</span>
          <span>{match.format}</span>
          {!activeRoom && opponentType === 'computer' && (
            <span className="px-1 bg-black text-[#a3f23d] text-[9px]">{botLevel === 'pro' ? 'PRO' : 'CASUAL'}</span>
          )}
        </div>

        {activeRoom && (
          <button
            onClick={handleCopyInviteLink}
            className="flex items-center gap-1.5 px-2 py-0.5 bg-black text-[#a3f23d] border-2 border-black font-num text-[11px] font-black shadow-[2px_2px_0_0_#000] whitespace-nowrap cursor-pointer"
            title="Copy the invite link"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#a3f23d]" />
            <span>{activeRoom.code.toUpperCase()}</span>
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          </button>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={toggleKeypad}
            className={`h-7 px-2 flex items-center gap-1 border-2 border-black font-num text-[10px] font-black shadow-[2px_2px_0_0_#000] cursor-pointer ${
              showTouchKeyboard ? 'bg-[#ffd60a] text-black' : 'bg-white text-black'
            }`}
            aria-pressed={showTouchKeyboard}
            title="Touch keypad (or press keys 0-6)"
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">KEYPAD</span>
          </button>
          <button
            onClick={toggleMute}
            className="h-7 w-7 flex items-center justify-center border-2 border-black bg-white text-black shadow-[2px_2px_0_0_#000] cursor-pointer"
            aria-label={muted ? 'Turn sound on' : 'Mute sound'}
            title={muted ? 'Sound off' : 'Sound on'}
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => setShowHowToPlay(true)}
            className="h-7 w-7 flex items-center justify-center border-2 border-black bg-white text-black shadow-[2px_2px_0_0_#000] cursor-pointer"
            aria-label="How to play"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
          <button onClick={toggleTheme} className="theme-toggle hidden sm:block" aria-label="Toggle theme">
            <div className="theme-toggle-knob" />
          </button>
          <button
            onClick={requestLeave}
            className="h-7 px-2.5 font-display text-xs bg-white text-black border-2 border-black shadow-[2px_2px_0_0_#000] cursor-pointer"
          >
            ← BACK
          </button>
        </div>
      </header>

      {/* Notices float over the game so nothing jumps */}
      {(disconnectedNames.length > 0 || roomNotice) && (
        <div className="absolute z-50 top-10 sm:top-11 left-1/2 -translate-x-1/2 w-[min(94%,40rem)] space-y-1 pointer-events-none" aria-live="polite">
          {disconnectedNames.length > 0 && (
            <div className="bg-[#ff3b30] text-white border-2 border-black px-3 py-1 font-num text-[11px] font-black uppercase shadow-[2px_2px_0_0_#000]">
              ⚠ {disconnectedNames.join(', ')} disconnected. Waiting for them to come back (the same link rejoins)...
            </div>
          )}
          {roomNotice && (
            <div className="bg-[#ffd60a] text-black border-2 border-black px-3 py-1 font-num text-[11px] font-black shadow-[2px_2px_0_0_#000]">
              {roomNotice}
            </div>
          )}
        </div>
      )}

      <main className="relative z-10 flex-1 min-h-0 w-full max-w-5xl mx-auto px-1.5 sm:px-2.5 py-1.5 sm:py-2 flex flex-col gap-1.5 sm:gap-2">
        {/* 1. Scoreboard */}
        <Scoreboard match={match} lastEvent={lastBallEvent} myTeamId={myTeamId} />

        {/* Ball-by-ball for this innings (newest on the right) */}
        {stripEvents.length > 0 && (
          <div className="flex items-center gap-1 bg-black/85 border-2 border-black px-1 py-1 flex-shrink-0">
            <span className="flex-shrink-0 px-1 font-num text-[9px] font-black text-[#ffd60a] uppercase">
              Inn {stripInnings === match.innings2 ? 2 : 1}
            </span>
            <div className="flex-1 min-w-0 flex justify-end gap-1 overflow-hidden">
              {stripEvents.slice(-40).map((ball, i, arr) => (
                <div
                  key={ball.ballNumber}
                  className={`flex-shrink-0 w-6 h-6 flex items-center justify-center font-num text-[11px] font-black border-2 border-black ${ballChipClass(ball)} ${
                    i === arr.length - 1 ? 'outline-2 outline-[#ffd60a]' : ''
                  }`}
                  title={ball.description}
                >
                  {ballLabel(ball, isBaseball)}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 2. Arena: camera feeds take all the height that is left */}
        <div className="relative flex-1 min-h-0">
          {is2v2 ? (
            (() => {
              const myP = myTeam.players[mySlot] ?? myTeam.players[0];
              const mateP = myTeam.players.find((p) => p.id !== myP?.id);
              const opp1 = oppTeam.players[0];
              const opp2 = oppTeam.players[1];
              const batterId = currentInnings?.activeBatterId;
              const bowlerId = currentInnings?.activeBowlerId;
              const roleOf = (id?: string) =>
                !isInnings ? '' : id === batterId ? 'BAT' : id === bowlerId ? roleWord : 'NEXT';
              const lastThrowOf = (id?: string) =>
                lastBallEvent && id && !shutterDown && (lastBallEvent.batterId === id || lastBallEvent.bowlerId === id)
                  ? id === lastBallEvent.batterId
                    ? lastBallEvent.batterThrow
                    : lastBallEvent.bowlerThrow
                  : null;
              const tile = (p: typeof opp1 | undefined, color: string, bg: string, label: string, ready: boolean) => {
                const role = roleOf(p?.id);
                const thrown = lastThrowOf(p?.id);
                return (
                  <FeedFrame color={color} title={p?.name || label} role={role} ready={ready && Boolean(role) && role !== 'NEXT'}>
                    <div className={`absolute inset-0 ${bg} flex flex-col items-center justify-center p-1 text-white`}>
                      {p?.isOut ? (
                        <span className="font-display text-lg sm:text-xl text-[#ff6b6b]">OUT</span>
                      ) : thrown !== null ? (
                        <span className="font-display text-3xl sm:text-4xl drop-shadow-[2px_2px_0_#000]">{thrown}</span>
                      ) : (
                        <Users className="w-6 h-6 sm:w-7 sm:h-7 text-white/80" />
                      )}
                      <span className="font-num text-[10px] text-white/70 uppercase mt-0.5">
                        {p?.isOut ? 'dismissed' : `${p?.runs ?? 0} runs`}
                      </span>
                    </div>
                  </FeedFrame>
                );
              };
              return (
                <div className="grid h-full gap-1.5 sm:gap-3 grid-rows-[minmax(0,3fr)_minmax(0,2fr)] sm:grid-rows-1 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                  <FeedFrame color="bg-[#ffd60a]" title={`${myName} (you)`} role={roleOf(myP?.id)} ready={myThrowReady}>
                    {myTracker}
                  </FeedFrame>
                  <div className="grid min-h-0 gap-1.5 sm:gap-2 grid-cols-3 sm:grid-cols-1 sm:grid-rows-3">
                    {tile(opp1, 'bg-[#ff6fb5]', 'bg-[#2563eb]', 'OPPONENT 1', oppThrowReady)}
                    {tile(opp2, 'bg-[#ff6fb5]', 'bg-[#1e3a8a]', 'OPPONENT 2', oppThrowReady)}
                    {tile(mateP, 'bg-[#a3f23d]', 'bg-[#1e293b]', 'TEAMMATE', myThrowReady)}
                  </div>
                </div>
              );
            })()
          ) : (
            /* 1v1: stacked on phones, side by side on wider screens */
            <div className="grid h-full gap-1.5 sm:gap-3 grid-rows-2 sm:grid-rows-1 sm:grid-cols-2">
              <FeedFrame
                color="bg-[#ffd60a]"
                title={myName}
                role={isInnings ? (myIsBatting ? 'BAT' : roleWord) : ''}
                ready={myThrowReady}
              >
                {myTracker}
              </FeedFrame>

              <FeedFrame
                color="bg-[#ff6fb5]"
                title={oppName}
                role={isInnings ? (oppIsBatting ? 'BAT' : roleWord) : ''}
                ready={oppThrowReady}
              >
                <div className="absolute inset-0 bg-[#2563eb] flex flex-col items-center justify-center p-2 text-white">
                  {activeRoom && activeRoom.players.length < 2 ? (
                    <div className="flex flex-col items-center justify-center text-center p-3 w-full h-full">
                      <div className="w-3.5 h-3.5 rounded-full bg-[#a3f23d] animate-ping mb-2" />
                      <span className="font-num text-xs sm:text-sm font-black uppercase tracking-wider text-[#ffd60a] mb-1">
                        WAITING FOR FRIEND TO JOIN...
                      </span>
                      <div className="bg-black/70 border-3 border-black px-4 py-1.5 mb-2.5 shadow-[2px_2px_0_0_#000]">
                        <span className="font-mono text-3xl font-black text-white tracking-widest">
                          {activeRoom.code.toUpperCase()}
                        </span>
                      </div>
                      <button
                        onClick={handleShareInvite}
                        className="px-4 py-2 bg-[#ffd60a] text-black border-2 border-black font-display text-xs sm:text-sm uppercase shadow-[3px_3px_0_0_#000] flex items-center gap-2 cursor-pointer"
                      >
                        {copied ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                        <span>{copied ? 'LINK COPIED!' : 'INVITE A FRIEND'}</span>
                      </button>
                    </div>
                  ) : activeRoom && remoteStream ? (
                    <RemoteVideo stream={remoteStream} label={oppName} shuttered={shutterDown} />
                  ) : activeRoom ? (
                    <div className="flex flex-col items-center justify-center">
                      <span className="font-num text-[10px] text-white/70 uppercase mb-1">Connecting video...</span>
                      <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-white/20 border-3 border-white flex items-center justify-center mb-1 shadow-[2px_2px_0_#000]">
                        <Users className="w-9 h-9 sm:w-11 sm:h-11 text-white" />
                      </div>
                      <span className="font-num text-xs sm:text-sm font-black uppercase tracking-wider text-white">{oppName}</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center">
                      <RobotIcon />
                      <span className="mt-1 px-1.5 bg-black/40 font-num text-[10px] font-black uppercase tracking-wider">
                        {botLevel === 'pro' ? 'Pro: learning your habits' : 'Casual'}
                      </span>
                    </div>
                  )}

                  {/* The opponent's last throw */}
                  {(activeRoom ? activeRoom.players.length >= 2 && !remoteStream : true) && oppDisplayedThrow !== null && (
                    <div className="relative z-10 font-display text-5xl sm:text-6xl text-white leading-none mt-1 drop-shadow-[2px_2px_0_#000]">
                      {oppDisplayedThrow}
                    </div>
                  )}
                  {!activeRoom && shutterDown && isInnings && (
                    <span className="absolute bottom-2 font-num text-[10px] font-black uppercase text-white/80">
                      {oppThrowReady ? 'Ready' : 'Thinking...'}
                    </span>
                  )}
                </div>
              </FeedFrame>
            </div>
          )}

          {/* Big result of the last ball */}
          {showReveal && lastBallEvent && (
            <BallReveal
              key={`${lastBallEvent.innings}-${lastBallEvent.ballNumber}-${match.ballHistory.length}`}
              event={lastBallEvent}
              isBaseball={isBaseball}
              myName={is2v2 ? playerName2(lastIBatted ? lastBallEvent.batterId : lastBallEvent.bowlerId) ?? myName : myName}
              oppName={is2v2 ? playerName2(lastIBatted ? lastBallEvent.bowlerId : lastBallEvent.batterId) ?? oppName : oppName}
              iBatted={lastIBatted}
            />
          )}
        </div>

        {/* 3. What is happening / what to do */}
        <CommentaryCard
          match={match}
          lastEvent={lastBallEvent}
          onCallToss={handleCallToss}
          onChooseToss={handleChooseToss}
          onPlayAgain={handlePlayAgain}
          onShowResult={match.phase === 'match_over' && !showSummary ? () => setHiddenResultKey(null) : undefined}
          myTeamId={myTeamId}
          isCaptain={isCaptain}
          myName={is2v2 ? myTeam.name : myName}
          oppName={oppName}
        />

        {/* 4. Touch keypad, docked */}
        {showTouchKeyboard && (
          <KeyboardFallback
            selectedThrow={lockedValue ?? pendingThrows[myKey]}
            disabled={!iAmActive || myThrowReady}
            onThrow={handlePlayerThrow}
            onClose={toggleKeypad}
          />
        )}
      </main>

      {/* Overlays over the whole screen */}
      {match.phase === 'innings_break' && (
        <InningsBreak
          key={`break-${match.innings1.balls}-${match.innings1.score}`}
          match={match}
          myTeamId={myTeamId}
          autoStartMs={INNINGS_BREAK_MS}
          onStart={handleStartSecondInnings}
        />
      )}
      {showSummary && resultKey && (
        <MatchSummary
          key={resultKey}
          match={match}
          myTeamId={myTeamId}
          myLabel={is2v2 ? myTeam.name : myName}
          oppLabel={oppName}
          series={seriesView}
          online={Boolean(activeRoom)}
          onPlayAgain={handlePlayAgain}
          onBack={handleBackToLanding}
          onHide={() => setHiddenResultKey(resultKey)}
        />
      )}
      {confirmLeave && (
        <div className="absolute inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
          <div className="w-full max-w-xs bg-white text-black border-4 border-black shadow-[6px_6px_0_0_#000] p-4 animate-bounce-in">
            <h3 className="font-display text-lg">LEAVE THE MATCH?</h3>
            <p className="font-num text-xs mt-1 mb-3">
              {activeRoom
                ? sessionRole === 'host'
                  ? 'You are the host: leaving ends the match for everyone.'
                  : 'Your friend will be left waiting for you.'
                : 'This match will be lost.'}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setConfirmLeave(false)} className="py-2 bg-[#a3f23d] border-3 border-black font-display text-sm shadow-[2px_2px_0_0_#000] cursor-pointer" autoFocus>
                STAY
              </button>
              <button onClick={handleBackToLanding} className="py-2 bg-white border-3 border-black font-display text-sm shadow-[2px_2px_0_0_#000] cursor-pointer">
                LEAVE
              </button>
            </div>
          </div>
        </div>
      )}
      {showHowToPlay && <HowToPlayModal onClose={() => setShowHowToPlay(false)} />}
    </div>
  );
}

/* =========================================== */
/* Feed frame: coloured title bar + content    */
/* =========================================== */
function FeedFrame({
  color,
  title,
  role,
  ready,
  children,
}: {
  color: string;
  title: string;
  role?: string;
  ready?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white border-3 sm:border-4 border-black shadow-[3px_3px_0_0_#000] sm:shadow-[4px_4px_0_0_#000] overflow-hidden flex flex-col min-h-0 min-w-0 h-full">
      <div className={`${color} border-b-2 sm:border-b-3 border-black px-2 py-0.5 flex items-center justify-between gap-1 text-black flex-shrink-0`}>
        <div className="flex items-center gap-1 font-num text-[10px] sm:text-xs font-black uppercase min-w-0">
          <span className="truncate">{title}</span>
          {role && <span className="opacity-75 flex-shrink-0">({role})</span>}
        </div>
        {ready && (
          <span className="font-num text-[9px] px-1 bg-[#a3f23d] border border-black font-black flex-shrink-0">READY</span>
        )}
      </div>
      <div className="relative flex-1 min-h-0 bg-black overflow-hidden">{children}</div>
    </div>
  );
}

function RobotIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-14 h-14 sm:w-20 sm:h-20 text-white drop-shadow-[2px_2px_0_#000]" aria-hidden>
      <rect x="11" y="1" width="2" height="3" rx="1" />
      <circle cx="12" cy="1" r="1.5" />
      <rect x="4" y="4" width="16" height="10" rx="2" />
      <rect x="7" y="7" width="3" height="3" rx="0.5" fill="#2563eb" />
      <rect x="14" y="7" width="3" height="3" rx="0.5" fill="#2563eb" />
      <rect x="9" y="11" width="6" height="1.5" rx="0.5" fill="#2563eb" />
      <rect x="2" y="7" width="2" height="4" rx="1" />
      <rect x="20" y="7" width="2" height="4" rx="1" />
      <path d="M5 15h14v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5z" />
      <rect x="2" y="16" width="2" height="4" rx="1" />
      <rect x="20" y="16" width="2" height="4" rx="1" />
    </svg>
  );
}

/* =========================================== */
/* How To Play Modal                           */
/* =========================================== */
function HowToPlayModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-[var(--overlay-bg)] z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border-4 border-black shadow-[8px_8px_0_0_#000] max-h-[90vh] overflow-y-auto animate-bounce-in">
        <div className="bg-[#ffd60a] border-b-4 border-black px-4 py-2 flex items-center justify-between text-black">
          <span className="font-display text-sm uppercase tracking-wider font-black">
            HOW TO PLAY ODDOREVE
          </span>
          <button onClick={onClose} className="p-1 hover:bg-black/10" aria-label="Close">
            <X className="w-4 h-4 text-black" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-black text-left">
          <p className="font-body text-xs text-[#333]">
            ODDOREVE is the classic hand cricket game played over webcam. Show your fingers to the camera — the AI reads your throws in real time with zero arguments!
          </p>

          <div>
            <h4 className="font-display text-xs uppercase tracking-wider mb-1.5 text-black">
              HAND THROWS (0 TO 6)
            </h4>
            <div className="grid grid-cols-2 gap-1.5 font-num text-xs">
              {[
                ['✊ Closed fist', '0'],
                ['☝️ One finger', '1'],
                ['✌️ Peace sign', '2'],
                ['🤟 Three fingers', '3'],
                ['🖖 Four fingers', '4'],
                ['🖐️ Open palm', '5'],
                ['👍 Thumbs up', '6'],
              ].map(([gesture, value]) => (
                <div key={gesture} className="p-1.5 bg-[#f5f0e1] border-2 border-black text-black">
                  <strong>{gesture}</strong> → {value}
                </div>
              ))}
            </div>
            <p className="font-num text-[10px] text-[#666] mt-1.5">
              * A ball with no hand in view is a re-ball.
            </p>
          </div>

          <div>
            <h4 className="font-display text-xs uppercase tracking-wider mb-1 text-black">
              RULES
            </h4>
            <ul className="space-y-1 text-xs font-body text-[#333] list-disc pl-4">
              <li><strong>3 - 2 - 1 - THROW!</strong> Show your number when it says THROW and hold it until it says LOCKED. Showing it on &quot;1&quot; works too.</li>
              <li><strong>No camera?</strong> Press keys 0-6, or turn on the KEYPAD and tap before THROW.</li>
              <li><strong>Cricket:</strong> Batter scores their throw. If both throw the same number → OUT!</li>
              <li><strong>Baseball:</strong> Difference of 1 (or 6 and 1) is a strike. 3 consecutive strikes = OUT! Same throw at 0 strikes = double runs! Hits reset strike count.</li>
              <li><strong>2v2 Mode:</strong> Both batters must be dismissed. Bowlers rotate every 6 balls (1 over).</li>
              <li><strong>Computer:</strong> Casual throws at random. Pro remembers which numbers you like and plays against them, so mix it up!</li>
            </ul>
          </div>

          <button onClick={onClose} className="nb-btn nb-btn--lime w-full text-xs border-3">
            GOT IT, LET&apos;S PLAY!
          </button>
        </div>
      </div>
    </div>
  );
}

/* =========================================== */
/* Online room lobby                           */
/* =========================================== */
function RoomLobby({
  room,
  myPlayerId,
  copied,
  notice,
  disconnectedNames,
  remoteStream,
  onStream,
  onCopy,
  onShare,
  onStart,
  onLeave,
}: {
  room: ServerRoom;
  myPlayerId: string;
  copied: boolean;
  notice: string | null;
  disconnectedNames: string[];
  remoteStream: MediaStream | null;
  onStream: (stream: MediaStream | null) => void;
  onCopy: () => void;
  onShare: () => void;
  onStart: () => void;
  onLeave: () => void;
}) {
  const capacity = room.format === '2v2' ? 4 : 2;
  const isHost = room.hostId === myPlayerId;
  const full = room.players.length >= capacity;
  const modeLabel = room.mode === 'baseball' ? '⚾ BASEBALL' : '🏏 HAND CRICKET';
  const slots = Array.from({ length: capacity }, (_, i) => room.players[i] ?? null);
  const me = room.players.find((p) => p.id === myPlayerId);
  const friend = room.format === '1v1' ? room.players.find((p) => p.id !== myPlayerId) : undefined;
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg-primary)] p-3 sm:p-4 select-none">
      <div className="w-full max-w-sm md:max-w-3xl grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] animate-slide-up">
        <div className="bg-white border-4 border-black shadow-[6px_6px_0_0_#000] text-black">
          <div className="bg-black px-4 py-2 flex items-center justify-between">
            <span className="font-num text-xs font-black text-[#a3f23d] uppercase">
              {modeLabel} · {room.format}
            </span>
            <button onClick={onLeave} className="font-num text-[11px] text-white/80 underline uppercase cursor-pointer">
              Leave
            </button>
          </div>
          <div className="p-4 space-y-3">
            <div className="bg-[#1a1a1a] border-3 border-black p-3 text-center">
              <div className="font-num text-[11px] text-[#aaa] uppercase mb-1">Room code</div>
              <div className="font-mono text-4xl font-black text-[#ffd60a] tracking-widest">
                {room.code.toUpperCase()}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={canShare ? onShare : onCopy}
                className="col-span-2 py-2.5 bg-[#ffd60a] border-3 border-black font-display text-sm uppercase shadow-[3px_3px_0_0_#000] flex items-center justify-center gap-2 cursor-pointer"
              >
                {canShare ? <Share2 className="w-4 h-4" /> : copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{canShare ? 'INVITE A FRIEND' : copied ? 'LINK COPIED!' : 'COPY INVITE LINK'}</span>
              </button>
              {canShare && (
                <button onClick={onCopy} className="col-span-2 font-num text-[11px] underline cursor-pointer">
                  {copied ? 'Link copied!' : 'or copy the link'}
                </button>
              )}
            </div>

            <div className="space-y-2">
              {slots.map((p, i) =>
                p ? (
                  <div
                    key={p.id}
                    className={`flex items-center gap-2.5 px-3 py-2 border-3 border-black font-num text-sm font-black ${
                      p.teamId === 'team_a' ? 'bg-[#a3f23d]' : 'bg-[#4dabf7]'
                    }`}
                  >
                    <span className="flex-1 truncate">{p.name}</span>
                    <span className="text-[10px] text-black/70">
                      {room.format === '2v2' ? (p.teamId === 'team_a' ? 'TEAM A' : 'TEAM B') : ''}
                      {p.isHost ? ' HOST' : ''}
                      {p.id === myPlayerId ? ' (YOU)' : ''}
                      {disconnectedNames.includes(p.name) ? ' · AWAY' : ''}
                    </span>
                  </div>
                ) : (
                  <div
                    key={`empty-${i}`}
                    className="flex items-center gap-2.5 px-3 py-2 border-3 border-dashed border-[#ccc] bg-[#f5f5f5] font-num text-sm text-[#999]"
                  >
                    <span className="w-2.5 h-2.5 rounded-full border-2 border-[#ccc] animate-pulse" />
                    Waiting for player {i + 1}...
                  </div>
                )
              )}
            </div>

            {isHost ? (
              <button
                onClick={onStart}
                disabled={!full}
                className="w-full py-3 bg-[#a3f23d] border-3 border-black font-display text-base font-black uppercase shadow-[4px_4px_0_0_#000] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {full ? 'START MATCH!' : `NEED ${capacity - room.players.length} MORE PLAYER${capacity - room.players.length === 1 ? '' : 'S'}`}
              </button>
            ) : (
              <div className="py-3 border-3 border-[#a3f23d] bg-[#f0ffd8] text-center font-num text-xs font-black uppercase">
                {full ? 'Waiting for the host to start...' : 'Waiting for more players to join...'}
              </div>
            )}

            <p className="font-num text-[10px] text-[#666] text-center">
              Peer-to-peer match: the host keeps this tab open for the whole game.
            </p>

            {notice && (
              <div className="p-2 bg-[#ffd60a] text-black border-2 border-black font-num text-xs font-bold">{notice}</div>
            )}
          </div>
        </div>

        {/* Camera check: see that your hand is read before the match starts */}
        <div className="bg-white border-4 border-black shadow-[6px_6px_0_0_#000] text-black flex flex-col">
          <div className="bg-[#ffd60a] border-b-3 border-black px-3 py-1.5 font-num text-[11px] font-black uppercase flex justify-between">
            <span>Camera check</span>
            <span className="text-black/60 normal-case font-bold">Show 1 to 6 fingers</span>
          </div>
          <div className={`grid gap-1 p-1 bg-black ${friend ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div className="relative aspect-[4/3]">
              <WebcamHandTracker playerLabel={me?.name ?? 'You'} onStream={onStream} />
            </div>
            {friend && (
              <div className="relative aspect-[4/3] bg-[#1e3a8a] flex items-center justify-center">
                {remoteStream ? (
                  <RemoteVideo stream={remoteStream} label={friend.name} shuttered={false} />
                ) : (
                  <span className="font-num text-[10px] font-black uppercase text-white/80 text-center px-2">
                    Connecting {friend.name}&apos;s video...
                  </span>
                )}
              </div>
            )}
          </div>
          <p className="font-num text-[10px] text-[#555] px-3 py-2">
            Good light and your hand fully in the frame work best. If the badge says <strong>SEES</strong> the right number,
            you are ready. No camera? You can play with keys 0-6.
          </p>
        </div>
      </div>
    </div>
  );
}

/* =========================================== */
/* Opponent live video (WebRTC)                */
/* =========================================== */
function RemoteVideo({ stream, label, shuttered }: { stream: MediaStream; label: string; shuttered: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) {
      ref.current.srcObject = stream;
      ref.current.play().catch(() => {});
    }
  }, [stream]);
  return (
    <div className="absolute inset-0 bg-black">
      <video ref={ref} playsInline autoPlay muted className="w-full h-full object-cover mirror" />
      {/* Sightscreen: nobody can see the other hand until both throws are locked */}
      {shuttered && (
        <div className="absolute inset-0 bg-[#1e3a8a] flex flex-col items-center justify-center text-center">
          <span className="font-display text-lg sm:text-xl text-white tracking-wider">SIGHTSCREEN</span>
          <span className="font-num text-[10px] text-white/80 uppercase">Hidden until both throws lock</span>
        </div>
      )}
      <span className="absolute left-1 bottom-1 px-1.5 py-0.5 bg-black/70 text-white font-num text-[10px] font-black uppercase">
        {label}
      </span>
    </div>
  );
}
