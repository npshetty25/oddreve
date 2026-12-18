/**
 * One shared MediaPipe HandLandmarker for the whole app.
 *
 * Loading the model takes a few seconds and holds WASM/GPU memory, so it is created once and
 * reused by every camera view (new games, the lobby, re-mounts) instead of once per mount.
 */
import type { HandLandmarker } from '@mediapipe/tasks-vision';

type Delegate = 'GPU' | 'CPU';

/** Keep the CDN version in step with the installed @mediapipe/tasks-vision version. */
const WASM_BASES = ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.1.0/wasm', '/wasm'];
const MODEL_PATHS = [
  '/models/hand_landmarker.task',
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
];

let loading: Promise<HandLandmarker> | null = null;
let current: { landmarker: HandLandmarker; delegate: Delegate } | null = null;
let lastTimestamp = 0;

async function create(delegates: Delegate[]): Promise<{ landmarker: HandLandmarker; delegate: Delegate }> {
  const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
  let lastError: unknown = null;
  // forVisionTasks only builds URLs; the WASM is actually fetched by createFromOptions, so the
  // fallback to the next WASM location has to wrap createFromOptions too.
  for (const base of WASM_BASES) {
    let fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
    try {
      fileset = await FilesetResolver.forVisionTasks(base);
    } catch (err) {
      lastError = err;
      continue;
    }
    for (const modelAssetPath of MODEL_PATHS) {
      for (const delegate of delegates) {
        try {
          const landmarker = await HandLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath, delegate },
            runningMode: 'VIDEO',
            numHands: 1,
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
          return { landmarker, delegate };
        } catch (err) {
          lastError = err;
          console.warn(`Hand model failed (${base}, ${modelAssetPath}, ${delegate})`, err);
        }
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Could not load the hand model');
}

/** The shared landmarker, loading it on first use. A failed load is retried on the next call. */
export function loadHandLandmarker(): Promise<HandLandmarker> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Hand tracking runs in the browser only'));
  if (!loading) {
    loading = create(['GPU', 'CPU']).then(
      (made) => {
        current = made;
        return made.landmarker;
      },
      (err) => {
        loading = null;
        throw err;
      }
    );
  }
  return loading;
}

/** Start downloading the model early (e.g. while players wait in the lobby). */
export function preloadHandLandmarker(): void {
  loadHandLandmarker().catch(() => {});
}

/**
 * Some GPUs create the landmarker fine but then fail on every frame. Swap to the CPU delegate.
 * Resolves to the CPU landmarker, or null when already on the CPU (nothing left to try).
 */
export async function switchToCpu(): Promise<HandLandmarker | null> {
  if (!current || current.delegate === 'CPU') return null;
  const old = current.landmarker;
  const made = await create(['CPU']);
  current = made;
  loading = Promise.resolve(made.landmarker);
  try {
    old.close();
  } catch {}
  return made.landmarker;
}

/** detectForVideo needs strictly increasing timestamps, across every camera view that uses it. */
export function nextVideoTimestamp(now: number): number {
  lastTimestamp = Math.max(now, lastTimestamp + 1);
  return lastTimestamp;
}
