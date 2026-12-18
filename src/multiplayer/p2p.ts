/**
 * Peer-to-peer online rooms (WebRTC via PeerJS).
 *
 * The HOST's browser is the room server: it owns the ServerRoom state and runs the same
 * pure `applyAction` rules used in tests. Guests only send actions and receive snapshots,
 * so there is no backend, no polling and nothing to lose on a serverless host.
 *
 * Signalling uses the free PeerJS cloud broker. Media/data go directly between browsers,
 * falling back to a TURN relay for strict NATs (see `iceServers`).
 */
import type { DataConnection, MediaConnection, Peer } from 'peerjs';
import { RoomAction, ServerRoom, TeamId } from './roomTypes';
import {
  applyAction,
  createRoom,
  generatePlayerId,
  generateRoomCode,
  isThrowingPhase,
  RoomError,
} from './roomLogic';
import { GameFormat, GameMode } from '@/engine/types';

const PEER_PREFIX = 'oddoreve-hc-';
const peerIdFor = (code: string) => `${PEER_PREFIX}${code.toLowerCase()}`;

/** Host heartbeat: pings (for round-trip time) and a room snapshot (for presence). */
const HEARTBEAT_MS = 2000;
/** Guest: how often / how many times to (re)try reaching the host before giving up. */
const RETRY_DELAY_MS = 1500;
const MAX_CONNECT_ATTEMPTS = 12;
const JOIN_TIMEOUT_MS = 30000;
const CONNECT_ATTEMPT_TIMEOUT_MS = 10000;

/** STUN + TURN. Provide your own TURN via NEXT_PUBLIC_TURN_* env vars for production. */
export function iceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];
  const url = process.env.NEXT_PUBLIC_TURN_URL;
  const username = process.env.NEXT_PUBLIC_TURN_USERNAME;
  const credential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL;
  if (url && username && credential) {
    const urls = url.split(',').map((u) => u.trim()).filter(Boolean);
    servers.push({ urls, username, credential });
  } else {
    // Best-effort public relay so strict NATs still work out of the box. It is shared and
    // rate limited; configure NEXT_PUBLIC_TURN_* for anything you depend on.
    servers.push({
      urls: [
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:443',
        'turn:openrelay.metered.ca:443?transport=tcp',
      ],
      username: 'openrelayproject',
      credential: 'openrelayproject',
    });
  }
  return servers;
}

type HostToGuest =
  | { t: 'room'; room: ServerRoom; serverTime: number }
  | { t: 'ping'; ts: number }
  | { t: 'countdown'; cycle: number; leadMs: number }
  | { t: 'error'; message: string; fatal?: boolean };

type GuestToHost = { t: 'action'; body: RoomAction } | { t: 'pong'; ts: number };

export interface P2PHandlers {
  onRoom(room: ServerRoom, serverTime: number): void;
  onCountdown(cycle: number, leadMs: number): void;
  onRemoteStream(stream: MediaStream | null): void;
  onError(message: string, fatal: boolean): void;
  /** Informational messages, e.g. "reconnecting..." */
  onNotice(message: string): void;
}

export interface P2PSession {
  role: 'host' | 'guest';
  code: string;
  playerId: string;
  /** Send a game action as this player. Never throws. */
  send(action: Omit<RoomAction, 'playerId'>): void;
  /** Host only: tell everyone to start the 3-2-1 for `cycle`. Returns the host's lead time in ms. */
  startCountdown(cycle: number): number;
  setLocalStream(stream: MediaStream | null): void;
  close(): void;
}

/** JSON turns Infinity into null; put it back. */
function revive(room: ServerRoom): ServerRoom {
  if (room.maxOvers == null) room.maxOvers = Infinity;
  if (room.match && room.match.maxOvers == null) room.match.maxOvers = Infinity;
  return room;
}

function errorType(e: unknown): string | undefined {
  return (e as { type?: string } | null)?.type;
}

/** Swap the camera track on a live call (e.g. after "Retry camera") without renegotiating. */
function replaceTracks(call: MediaConnection, stream: MediaStream) {
  const pc = call.peerConnection;
  if (!pc) return;
  for (const sender of pc.getSenders()) {
    const kind = sender.track?.kind ?? 'video';
    const next = stream.getTracks().find((t) => t.kind === kind);
    if (next && sender.track !== next) sender.replaceTrack(next).catch(() => {});
  }
}

function openPeer(PeerCtor: typeof Peer, id?: string): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const peer = id
      ? new PeerCtor(id, { config: { iceServers: iceServers() } })
      : new PeerCtor({ config: { iceServers: iceServers() } });
    const onErr = (e: Error) => {
      peer.off('open', onOpen);
      peer.destroy();
      reject(e);
    };
    const onOpen = () => {
      peer.off('error', onErr);
      resolve(peer);
    };
    peer.once('open', onOpen);
    peer.once('error', onErr);
  });
}

/* ------------------------------ HOST ------------------------------ */

export async function hostRoom(
  opts: { playerName: string; mode: GameMode; format: GameFormat },
  h: P2PHandlers
): Promise<P2PSession> {
  const { Peer: PeerCtor } = await import('peerjs');

  let peer: Peer | null = null;
  let code = '';
  for (let i = 0; i < 8 && !peer; i++) {
    code = generateRoomCode();
    try {
      peer = await openPeer(PeerCtor, peerIdFor(code));
    } catch (e) {
      const type = errorType(e);
      if (type !== 'unavailable-id') {
        throw new Error(`Could not reach the matchmaking server (${type ?? 'network'}). Check your internet and try again.`);
      }
    }
  }
  if (!peer) throw new Error('Could not allocate a room code, please try again');
  const livePeer = peer;

  const playerId = generatePlayerId();
  const room = createRoom({
    code,
    hostId: playerId,
    hostName: opts.playerName,
    mode: opts.mode,
    format: opts.format,
  });

  const conns = new Map<string, DataConnection>(); // playerId -> connection
  const owner = new Map<DataConnection, string>(); // connection -> playerId
  const rtts = new Map<string, number[]>(); // playerId -> recent round trips
  const calls = new Map<string, MediaConnection>(); // remote peer id -> current video call
  const unanswered = new Set<MediaConnection>(); // calls waiting for the host's camera
  let localStream: MediaStream | null = null;
  let closed = false;

  const rttOf = (id: string) => {
    const list = rtts.get(id);
    return list && list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
  };

  const sendTo = (c: DataConnection, msg: HostToGuest) => {
    if (!c.open) return;
    try {
      c.send(msg);
    } catch (e) {
      console.warn('send failed', e);
    }
  };

  /**
   * What one guest is allowed to see. The other team's pending throw is masked (any non-null
   * value means "ready"), so nobody can read it from the network before throwing themselves.
   */
  const snapshotFor = (teamId: TeamId | undefined): ServerRoom => {
    const mine = teamId === 'team_b' ? 'teamB' : 'teamA';
    const mask = (key: 'teamA' | 'teamB') => {
      const v = room.pendingThrows[key];
      return v === null || key === mine ? v : 0;
    };
    return { ...room, pendingThrows: { teamA: mask('teamA'), teamB: mask('teamB') } };
  };

  const broadcast = () => {
    const serverTime = Date.now();
    const me = room.players.find((p) => p.id === playerId);
    if (me) me.lastSeen = serverTime;
    conns.forEach((c, id) => {
      const teamId = room.players.find((p) => p.id === id)?.teamId;
      sendTo(c, { t: 'room', room: snapshotFor(teamId), serverTime });
    });
    h.onRoom(structuredClone(room), serverTime);
  };

  const apply = (action: RoomAction): string | null => {
    try {
      applyAction(room, action);
      broadcast();
      return null;
    } catch (e) {
      if (e instanceof RoomError) return e.message;
      console.error('Room action failed', e);
      return 'Something went wrong with that action';
    }
  };

  const answer = (call: MediaConnection) => {
    unanswered.delete(call);
    call.answer(localStream ?? undefined);
  };

  livePeer.on('call', (call) => {
    if (room.format === '2v2' || closed) {
      call.close();
      return;
    }
    const prev = calls.get(call.peer);
    calls.set(call.peer, call);
    if (prev && prev !== call) {
      unanswered.delete(prev);
      prev.close();
    }
    call.on('stream', (s) => {
      if (calls.get(call.peer) === call) h.onRemoteStream(s);
    });
    const drop = () => {
      unanswered.delete(call);
      if (calls.get(call.peer) === call) {
        calls.delete(call.peer);
        h.onRemoteStream(null);
      }
    };
    call.on('close', drop);
    call.on('error', drop);
    if (localStream) answer(call);
    else unanswered.add(call);
  });

  livePeer.on('connection', (conn) => {
    conn.on('data', (raw) => {
      if (closed) return;
      const msg = raw as GuestToHost;
      if (!msg || typeof msg !== 'object') return;

      if (msg.t === 'pong') {
        const id = owner.get(conn);
        if (id) {
          const list = rtts.get(id) ?? [];
          list.push(Date.now() - msg.ts);
          if (list.length > 5) list.shift();
          rtts.set(id, list);
          const p = room.players.find((x) => x.id === id);
          if (p) p.lastSeen = Date.now();
        }
        return;
      }
      if (msg.t !== 'action' || !msg.body) return;
      const body = msg.body;

      if (body.action === 'join') {
        const known = room.players.some((p) => p.id === body.playerId);
        try {
          applyAction(room, body);
        } catch (e) {
          sendTo(conn, { t: 'error', message: e instanceof RoomError ? e.message : 'Could not join', fatal: true });
          return;
        }
        const old = conns.get(body.playerId);
        owner.set(conn, body.playerId);
        conns.set(body.playerId, conn);
        if (old && old !== conn) {
          owner.delete(old);
          old.close();
        }
        const p = room.players.find((x) => x.id === body.playerId);
        if (p) p.lastSeen = Date.now();
        sendTo(conn, { t: 'ping', ts: Date.now() });
        if (known && room.stage === 'playing' && isThrowingPhase(room.match?.phase)) {
          // A player came back mid-ball and missed its countdown: throw this ball again.
          apply({ action: 'reball', playerId: body.playerId, cycle: room.ballCycle, reason: 'rejoin' });
        } else {
          broadcast();
        }
        if (known && room.stage !== 'lobby') h.onNotice(`${p?.name ?? 'Your opponent'} is back`);
        return;
      }

      if (owner.get(conn) !== body.playerId) return; // spoofed / not joined
      const err = apply(body);
      if (err) sendTo(conn, { t: 'error', message: err });
    });

    conn.on('close', () => {
      const id = owner.get(conn);
      owner.delete(conn);
      if (!id || conns.get(id) !== conn) return; // never joined, or replaced by a newer connection
      conns.delete(id);
      if (closed) return;
      if (room.stage === 'lobby') {
        apply({ action: 'leave', playerId: id });
        return;
      }
      // Mid-match: keep their seat so they can rejoin, and show them as away right now.
      const p = room.players.find((x) => x.id === id);
      if (p) {
        p.lastSeen = 0;
        broadcast();
      }
    });
  });

  livePeer.on('error', (e) => {
    if (closed) return;
    const type = errorType(e);
    // A guest that went away shows up here as peer-unavailable; presence already covers it.
    if (type === 'peer-unavailable') return;
    h.onError(`Connection problem (${type ?? 'unknown'})`, false);
  });
  livePeer.on('disconnected', () => {
    // Lost the matchmaking broker; existing connections keep working. Re-register so guests
    // can still (re)join.
    setTimeout(() => {
      if (!closed && !livePeer.destroyed && livePeer.disconnected) {
        try {
          livePeer.reconnect();
        } catch {}
      }
    }, 1000);
  });

  const timer = setInterval(() => {
    conns.forEach((c) => sendTo(c, { t: 'ping', ts: Date.now() }));
    broadcast();
  }, HEARTBEAT_MS);

  broadcast();

  return {
    role: 'host',
    code,
    playerId,
    send(action) {
      const err = apply({ ...action, playerId } as RoomAction);
      if (err) h.onError(err, false);
    },
    startCountdown(cycle) {
      const worst = Math.max(0, ...Array.from(conns.keys()).map(rttOf));
      const leadMs = Math.round(Math.min(3000, Math.max(600, 1.5 * worst + 300)));
      // Each guest starts half its round trip early, so its 3-2-1 lines up with the host's.
      conns.forEach((c, id) =>
        sendTo(c, { t: 'countdown', cycle, leadMs: Math.max(0, Math.round(leadMs - rttOf(id) / 2)) })
      );
      return leadMs;
    },
    setLocalStream(stream) {
      localStream = stream;
      if (!stream) return;
      Array.from(unanswered).forEach(answer);
      calls.forEach((call) => replaceTracks(call, stream));
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      conns.forEach((c) => sendTo(c, { t: 'error', message: 'The host ended the match.', fatal: true }));
      setTimeout(() => {
        conns.forEach((c) => c.close());
        calls.forEach((c) => c.close());
        livePeer.destroy();
      }, 150);
    },
  };
}

/* ------------------------------ GUEST ------------------------------ */

export async function joinRoom(
  opts: { code: string; playerName: string; playerId?: string },
  h: P2PHandlers
): Promise<P2PSession> {
  const { Peer: PeerCtor } = await import('peerjs');
  const code = opts.code.trim().toLowerCase();
  const hostPeerId = peerIdFor(code);
  const playerId = opts.playerId ?? generatePlayerId();
  const peer = await openPeer(PeerCtor).catch((e) => {
    throw new Error(
      `Could not reach the matchmaking server (${errorType(e) ?? 'network'}). Check your internet and try again.`
    );
  });

  return new Promise<P2PSession>((resolve, reject) => {
    let conn: DataConnection | null = null;
    let call: MediaConnection | null = null;
    let localStream: MediaStream | null = null;
    let settled = false;
    let closed = false;
    let is2v2 = false;
    let attempts = 0; // since the last successful connection
    let everConnected = false;
    let reconnecting = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let joinTimer: ReturnType<typeof setTimeout> | null = null;

    const fail = (msg: string) => {
      if (closed) return;
      if (settled) {
        h.onError(msg, true);
      } else {
        settled = true;
        reject(new Error(msg));
      }
      session.close();
    };

    const startCall = () => {
      if (call || closed || is2v2 || !localStream || !conn?.open) return;
      const c = peer.call(hostPeerId, localStream);
      if (!c) return;
      call = c;
      c.on('stream', (s) => {
        if (call === c) h.onRemoteStream(s);
      });
      const drop = () => {
        if (call === c) {
          call = null;
          h.onRemoteStream(null);
        }
      };
      c.on('close', drop);
      c.on('error', drop);
    };

    const dropCall = () => {
      const c = call;
      call = null;
      if (c) {
        c.close();
        h.onRemoteStream(null);
      }
    };

    const retry = () => {
      if (closed || retryTimer) return;
      if (attempts >= MAX_CONNECT_ATTEMPTS) {
        fail(
          everConnected
            ? 'Lost the connection to the host. They may have closed the game.'
            : "Couldn't find a room with that code. Check it with your friend - the host must keep the game tab open."
        );
        return;
      }
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, RETRY_DELAY_MS);
    };

    const connect = () => {
      if (closed) return;
      if (peer.destroyed) {
        fail('Lost the connection to the matchmaking server.');
        return;
      }
      if (peer.disconnected) {
        // New connections need the broker for signalling.
        try {
          peer.reconnect();
        } catch {}
      }
      attempts += 1;
      const c = peer.connect(hostPeerId, { reliable: true, serialization: 'json' });
      conn = c;
      let opened = false;
      // A connection attempt can stall without any error (e.g. ICE never completes).
      const openTimer = setTimeout(() => {
        if (!opened) lost();
      }, CONNECT_ATTEMPT_TIMEOUT_MS);

      c.on('open', () => {
        clearTimeout(openTimer);
        if (conn !== c || closed) return;
        opened = true;
        attempts = 0;
        c.send({ t: 'action', body: { action: 'join', playerId, playerName: opts.playerName } } satisfies GuestToHost);
      });

      c.on('data', (raw) => {
        if (conn !== c || closed) return;
        const msg = raw as HostToGuest;
        switch (msg?.t) {
          case 'room': {
            const room = revive(msg.room);
            is2v2 = room.format === '2v2';
            h.onRoom(room, msg.serverTime);
            if (room.players.some((p) => p.id === playerId)) {
              everConnected = true;
              if (!settled) {
                settled = true;
                if (joinTimer) clearTimeout(joinTimer);
                resolve(session);
              }
              if (reconnecting) {
                reconnecting = false;
                h.onNotice('Reconnected to the host');
              }
              startCall();
            }
            break;
          }
          case 'ping':
            c.send({ t: 'pong', ts: msg.ts } satisfies GuestToHost);
            break;
          case 'countdown':
            h.onCountdown(msg.cycle, msg.leadMs);
            break;
          case 'error':
            if (msg.fatal) fail(msg.message);
            else h.onError(msg.message, false);
            break;
        }
      });

      function lost() {
        clearTimeout(openTimer);
        if (conn !== c || closed) return;
        conn = null;
        try {
          c.close();
        } catch {}
        if (opened) {
          dropCall();
          reconnecting = true;
          h.onNotice('Connection to the host dropped - reconnecting...');
        }
        retry();
      }
      c.on('close', lost);
      c.on('error', lost);
    };

    peer.on('error', (e) => {
      if (closed) return;
      const type = errorType(e);
      if (type === 'peer-unavailable') {
        if (conn?.open) return; // about a call, not our working data connection
        // PeerJS leaves the pending connection hanging: drop it and try again shortly.
        const c = conn;
        conn = null;
        try {
          c?.close();
        } catch {}
        retry();
        return;
      }
      if (
        type === 'network' ||
        type === 'disconnected' ||
        type === 'socket-error' ||
        type === 'socket-closed' ||
        type === 'server-error'
      ) {
        if (!settled) {
          fail(`Could not reach the matchmaking server (${type}). Check your internet and try again.`);
        }
        // During a match the direct connection keeps working without the broker.
        return;
      }
      if (!settled) fail(`Connection problem (${type ?? 'unknown'})`);
      else h.onError(`Connection problem (${type ?? 'unknown'})`, false);
    });

    peer.on('disconnected', () => {
      setTimeout(() => {
        if (!closed && !peer.destroyed && peer.disconnected) {
          try {
            peer.reconnect();
          } catch {}
        }
      }, 1000);
    });

    const session: P2PSession = {
      role: 'guest',
      code,
      playerId,
      send(action) {
        if (conn?.open) conn.send({ t: 'action', body: { ...action, playerId } as RoomAction } satisfies GuestToHost);
      },
      startCountdown() {
        return 0;
      },
      setLocalStream(stream) {
        localStream = stream;
        if (!stream) return;
        if (call) replaceTracks(call, stream);
        else startCall();
      },
      close() {
        if (closed) return;
        closed = true;
        if (retryTimer) clearTimeout(retryTimer);
        if (joinTimer) clearTimeout(joinTimer);
        try {
          if (conn?.open) conn.send({ t: 'action', body: { action: 'leave', playerId } } satisfies GuestToHost);
        } catch {}
        setTimeout(() => {
          try {
            call?.close();
          } catch {}
          peer.destroy();
        }, 150);
      },
    };

    joinTimer = setTimeout(() => {
      if (!settled) fail('Timed out connecting to the room. Check the code and try again.');
    }, JOIN_TIMEOUT_MS);

    connect();
  });
}
