# ODDOREVE 🏏⚾

**ODDOREVE** is a next-generation browser-based hand cricket and baseball game powered by client-side MediaPipe landmark detection, pure TypeScript game mechanics, Zustand state management, and cryptographic anti-cheat multiplayer commitments.

Developed by [@npshetty25](https://github.com/npshetty25).

---

## ⚡ Quick Start

```bash
# Install dependencies
npm install

# Run unit tests
npm test

# Run local development server
npm run dev
```

Visit [http://localhost:3000](http://localhost:3000) in your browser.

---

## ✋ Hand Gestures & Landmark Detection (Values 0–6)

- **`0`**: Closed Fist (all fingers tucked)
- **`1`**: One (index finger extended)
- **`2`**: Two / Peace (index + middle fingers extended)
- **`3`**: Three (index + middle + ring extended)
- **`4`**: Four (four fingers extended, thumb folded)
- **`5`**: Open Palm (all 5 digits extended)
- **`6`**: Thumbs Up (upright thumb, other fingers folded)

> **Throw timing**: every ball counts down **3 - 2 - 1 - THROW!**. Show your number when THROW appears and
> hold it until it says LOCKED (~0.8 s). The camera's most common reading in that window is your throw; players who
> already show their number on "1" are read correctly too. No hand at all = re-ball.
> **Accessible Fallback**: the touch keypad and keys **0–6** lock a throw for the current ball if you have no camera.
> **Camera**: needs a secure page (`https://` or `localhost`). Opening the dev server on a phone over plain
> `http://192.168...` will not get camera access.

---

## 🎮 Game Modes

### 1. Cricket Mode
- **Toss**: One player calls Odd or Even; both throw. Sum determines the toss winner, who elects to Bat or Bowl.
- **Innings**: Batter scores their throw. If both throws match, the batter is **OUT**!
- **Target Chase**: Second innings chases `Target = First Innings Score + 1`.

### 2. Baseball Mode
- $|b - o| = 1 \implies$ **Strike** (3 strikes = OUT).
- $b = o$: If 0 strikes $\implies$ **Double Runs ($2 \times b$)**; if 1 strike $\implies$ counts as a Strike.
- Otherwise $\implies$ batter scores $b$ runs.

### 3. 2v2 Team Format (Until Both Batters Are Out)
- Two named players per team.
- Innings continues until both batters on the team are dismissed.
- Bowling alternates every over (every 6 balls).

### 4. 🤖 Play Against Computer
- Play solo matches against the computer. Pick a level on the setup screen:
  - **Casual**: throws at random.
  - **Pro**: remembers which numbers you throw (and what you throw after each number), predicts your
    next throw and picks its own by expected result under the real rules, with some randomness (`src/engine/bot.ts`).
- Rematches keep a series score (`You 2 - 1 Computer`).

### 5. Match flow & extras
- After every ball a big result card shows both throws and the call (FOUR!, OUT!, STRIKE!...).
- Innings break card with the first-innings summary and target; the second innings starts by itself after a few seconds (or START NOW).
- Match summary: both innings ball by ball, 4s/6s/dots, series score, PLAY AGAIN / SHARE / MENU.
- Sound effects and phone vibration (mute button in the top bar; remembered).
- Profile stats on the home screen: played, won, best score, win streak.
- Touch keypad docks under the game (KEYPAD button, remembered); keys 0-6 always work.
- Online lobby has a camera check (your hand reading + your friend's video) and a share button; rematches alternate who calls the toss.

---

## 🌐 Fair Play Online

- **Room Code**: Host creates a room and shares the 5-character code or invite link.
- **Sightscreen**: the opponent's video is hidden from the start of the 3-2-1 until both throws are locked,
  so nobody can react to the other hand.
- **Hidden throws**: a throw that is waiting for the other player is sent to guests only as "ready", never as a value.
- **Synchronised countdown**: each guest's countdown starts early by half its measured round-trip time, so both
  players reach THROW together.
- **Rejoin**: if a guest's connection drops (or they refresh), they reconnect to the same seat automatically and
  the current ball is thrown again. The host's tab runs the room, so the match ends if the host leaves.

(`src/multiplayer/commitment.ts` / `roomManager.ts` hold an earlier commit-reveal design for a server; the
peer-to-peer mode does not use them.)

---

## 🧪 Testing

```bash
npm test
```

Runs tests across:
- Cricket rules & chase resolution
- Baseball strikes, doubles, and strike-out conditions
- 2v2 rotation and all-out state
- Vision classifier and the THROW capture window
- Room rules (lobby, toss, re-balls, rejoin, series score, alternating toss call)
- Computer opponent (casual vs pro behaviour)
- Peer-to-peer rooms against an in-memory PeerJS fake (hidden throws, countdown sync, reconnect, host leaving)

---

## 🌐 Playing with friends (peer-to-peer)

Friend matches are **peer-to-peer WebRTC** (PeerJS). There is no game server or database:
the host's browser runs the room and the guest connects straight to it, so it works on any
static/serverless host (Vercel included) with nothing to configure.

- The host creates a room and shares the 5-letter code or invite link.
- The host must keep the game tab open for the whole match (if they leave, the room ends).
- Both players see each other's live video in 1v1. 2v2 shares game data only.
- Every ball uses a synchronized **3 - 2 - 1 - THROW!** countdown; each camera is read in a short
  window around THROW, so both throws happen at the same moment.

### TURN relay (for strict networks)

Most connections are direct. Some corporate/mobile networks need a TURN relay. Out of the box
the app falls back to a shared public relay (best-effort, rate limited). For reliable results
create a free TURN account (e.g. Metered.ca Open Relay or Cloudflare Calls) and set:

```bash
NEXT_PUBLIC_TURN_URL=turn:your-turn-host:443,turn:your-turn-host:443?transport=tcp
NEXT_PUBLIC_TURN_USERNAME=your-username
NEXT_PUBLIC_TURN_CREDENTIAL=your-credential
```

These are public (browser-side) values, so use a TURN credential meant for client use.
