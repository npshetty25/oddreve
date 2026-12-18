import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import type { ServerRoom } from '../roomTypes';

/* An in-memory stand-in for PeerJS: a broker of peer ids, data connections with optional latency. */
const fakes = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;
  class Emitter {
    private listeners = new Map<string, { fn: Handler; once: boolean }[]>();
    private list(ev: string) {
      let l = this.listeners.get(ev);
      if (!l) {
        l = [];
        this.listeners.set(ev, l);
      }
      return l;
    }
    on(ev: string, fn: Handler) {
      this.list(ev).push({ fn, once: false });
      return this;
    }
    once(ev: string, fn: Handler) {
      this.list(ev).push({ fn, once: true });
      return this;
    }
    off(ev: string, fn: Handler) {
      this.listeners.set(ev, this.list(ev).filter((x) => x.fn !== fn));
      return this;
    }
    emit(ev: string, ...args: unknown[]) {
      const current = [...this.list(ev)];
      this.listeners.set(ev, this.list(ev).filter((x) => !x.once));
      current.forEach((x) => x.fn(...args));
    }
  }

  const net = { latency: 0 };
  const broker = new Map<string, FakePeer>();
  let anon = 0;

  class FakeDataConnection extends Emitter {
    open = false;
    closed = false;
    other: FakeDataConnection | null = null;
    constructor(public peer: string, public owner: FakePeer) {
      super();
      owner.conns.add(this);
    }
    send(msg: unknown) {
      if (!this.open) return;
      const copy = JSON.parse(JSON.stringify(msg));
      const target = this.other;
      setTimeout(() => {
        if (target && target.open) target.emit('data', copy);
      }, net.latency);
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.open = false;
      this.owner.conns.delete(this);
      setTimeout(() => this.emit('close'), 0);
      const other = this.other;
      if (other && !other.closed) setTimeout(() => other.close(), net.latency);
    }
  }

  class FakePeer extends Emitter {
    id: string;
    destroyed = false;
    disconnected = false;
    conns = new Set<FakeDataConnection>();
    constructor(idOrOptions?: unknown) {
      super();
      this.id = typeof idOrOptions === 'string' ? idOrOptions : `anon-${++anon}`;
      setTimeout(() => {
        if (broker.has(this.id)) {
          this.emit('error', Object.assign(new Error('taken'), { type: 'unavailable-id' }));
          return;
        }
        broker.set(this.id, this);
        this.emit('open', this.id);
      }, 0);
    }
    connect(peerId: string) {
      const local = new FakeDataConnection(peerId, this);
      setTimeout(() => {
        const remotePeer = broker.get(peerId);
        if (!remotePeer || remotePeer.destroyed) {
          this.emit('error', Object.assign(new Error('unavailable'), { type: 'peer-unavailable' }));
          return;
        }
        const remote = new FakeDataConnection(this.id, remotePeer);
        local.other = remote;
        remote.other = local;
        remotePeer.emit('connection', remote);
        setTimeout(() => {
          if (local.closed || remote.closed) return;
          local.open = true;
          remote.open = true;
          remote.emit('open');
          local.emit('open');
        }, net.latency);
      }, net.latency);
      return local;
    }
    call() {
      return null;
    }
    reconnect() {
      this.disconnected = false;
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      if (broker.get(this.id) === this) broker.delete(this.id);
      [...this.conns].forEach((c) => c.close());
    }
  }

  return { net, broker, FakePeer };
});

vi.mock('peerjs', () => ({ Peer: fakes.FakePeer }));

import { hostRoom, joinRoom, P2PHandlers } from '../p2p';

function recorder() {
  const rec = {
    rooms: [] as { room: ServerRoom; serverTime: number }[],
    countdowns: [] as { cycle: number; leadMs: number }[],
    errors: [] as { message: string; fatal: boolean }[],
    notices: [] as string[],
  };
  const h: P2PHandlers = {
    onRoom: (room, serverTime) => rec.rooms.push({ room, serverTime }),
    onCountdown: (cycle, leadMs) => rec.countdowns.push({ cycle, leadMs }),
    onRemoteStream: () => {},
    onError: (message, fatal) => rec.errors.push({ message, fatal }),
    onNotice: (message) => rec.notices.push(message),
  };
  const last = () => rec.rooms[rec.rooms.length - 1];
  return { rec, h, room: () => last()?.room, serverTime: () => last()?.serverTime ?? 0 };
}

/** Advance fake time in small steps until `cond` holds. */
async function until(cond: () => boolean, maxMs = 5000) {
  for (let t = 0; t <= maxMs; t += 10) {
    if (cond()) return;
    await vi.advanceTimersByTimeAsync(10);
  }
  throw new Error('condition not met in time');
}

async function connectPair() {
  const H = recorder();
  const G = recorder();
  const hostPromise = hostRoom({ playerName: 'Host', mode: 'cricket', format: '1v1' }, H.h);
  let host: Awaited<typeof hostPromise> | null = null;
  hostPromise.then((s) => (host = s));
  await until(() => host !== null);
  const guestPromise = joinRoom({ code: host!.code, playerName: 'Guest', playerId: 'guest-1' }, G.h);
  let guest: Awaited<typeof guestPromise> | null = null;
  guestPromise.then((s) => (guest = s));
  await until(() => guest !== null);
  return { host: host!, guest: guest!, H, G };
}

beforeAll(async () => {
  await import('peerjs'); // load the mocked module once so later dynamic imports are instant
});

beforeEach(() => {
  vi.useFakeTimers();
  fakes.broker.clear();
  fakes.net.latency = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('peer-to-peer rooms', () => {
  it('lets a guest join and play the toss; the guest never sees the host pending throw', async () => {
    const { host, guest, H, G } = await connectPair();
    expect(G.room()?.players.map((p) => p.name)).toEqual(['Host', 'Guest']);

    host.send({ action: 'start' });
    host.send({ action: 'toss_call', call: 'odd' } as never);
    await until(() => G.room()?.match?.phase === 'toss_throw');
    const cycle = G.room()!.ballCycle;

    host.send({ action: 'toss_throw', value: 5, cycle } as never);
    await until(() => G.room()?.pendingThrows.teamA !== null);
    expect(H.room()?.pendingThrows.teamA).toBe(5);
    expect(G.room()?.pendingThrows.teamA).toBe(0); // "ready", value hidden

    guest.send({ action: 'toss_throw', value: 2, cycle } as never);
    await until(() => G.room()?.match?.phase === 'toss_result');
    expect(G.room()?.match?.toss).toMatchObject({ teamAThrow: 5, teamBThrow: 2, winnerTeamId: 'team_a' });
    host.close();
    guest.close();
  });

  it('starts each guest countdown early by half its round trip', async () => {
    fakes.net.latency = 200; // one way -> 400ms round trip
    const { host, guest, G } = await connectPair();
    await vi.advanceTimersByTimeAsync(2500); // heartbeat pings measure the round trip

    const hostLead = host.startCountdown(7);
    expect(hostLead).toBe(900); // 1.5 * 400 + 300
    await until(() => G.rec.countdowns.length > 0);
    expect(G.rec.countdowns[0]).toEqual({ cycle: 7, leadMs: 700 }); // arrives 200ms later, starts 200ms sooner
    host.close();
    guest.close();
  });

  it('shows a dropped guest as away at once, reconnects them to the same seat, and re-throws the ball', async () => {
    const { host, guest, H, G } = await connectPair();
    host.send({ action: 'start' });
    host.send({ action: 'toss_call', call: 'even' } as never);
    await until(() => G.room()?.match?.phase === 'toss_throw');
    const cycle = H.room()!.ballCycle;

    // the network drops the guest's connection
    const hostPeer = fakes.broker.get(`oddoreve-hc-${host.code}`)!;
    [...hostPeer.conns][0].close();
    await until(() => H.room()?.players.find((p) => p.name === 'Guest')?.lastSeen === 0);
    expect(G.rec.notices).toContain('Connection to the host dropped - reconnecting...');

    // the guest comes back by itself
    await until(() => G.rec.notices.includes('Reconnected to the host'), 10000);
    expect(H.rec.notices).toContain('Guest is back');
    expect(H.room()?.players).toHaveLength(2);
    expect(H.room()?.ballCycle).toBe(cycle + 1);
    expect(H.room()?.reball).toMatchObject({ reason: 'rejoin', by: 'Guest' });
    expect(G.rec.errors.filter((e) => e.fatal)).toEqual([]);
    host.close();
    guest.close();
  });

  it('lets a guest that refreshed rejoin a running match with the same id', async () => {
    const { host, guest, H } = await connectPair();
    host.send({ action: 'start' });
    guest.close(); // e.g. the tab was reloaded
    await until(() => H.room()?.players.find((p) => p.name === 'Guest')?.lastSeen === 0);

    const G2 = recorder();
    let again: Awaited<ReturnType<typeof joinRoom>> | null = null;
    joinRoom({ code: host.code, playerName: 'Guest', playerId: 'guest-1' }, G2.h).then((s) => (again = s));
    await until(() => again !== null);
    expect(G2.room()?.stage).toBe('playing');
    expect(G2.room()?.players).toHaveLength(2);
    host.close();
    again!.close();
  });

  it('tells the guest clearly when the host leaves', async () => {
    const { host, G } = await connectPair();
    host.close();
    await until(() => G.rec.errors.length > 0);
    expect(G.rec.errors[0]).toEqual({ message: 'The host ended the match.', fatal: true });
  });

  it('gives up with a helpful message when no room has that code', async () => {
    const G = recorder();
    let error: Error | null = null;
    joinRoom({ code: 'zzzzz', playerName: 'Guest' }, G.h).catch((e) => (error = e));
    await until(() => error !== null, 40000);
    expect(error!.message).toMatch(/Couldn't find a room with that code/);
  });
});
