'use client';

import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { HandLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { classifyHandGesture } from '@/vision/classifier';
import { pickThrow, ThrowSample } from '@/vision/capture';
import { loadHandLandmarker, nextVideoTimestamp, switchToCpu } from '@/vision/handLandmarker';
import { ThrowValue } from '@/engine/types';
import { AlertCircle, RefreshCw, Loader2 } from 'lucide-react';

/** Readings older than this are dropped from the buffer used at capture time. */
const SAMPLE_RETENTION_MS = 2500;
/** ~30 readings a second is plenty and keeps slow laptops responsive. */
const DETECT_INTERVAL_MS = 33;
/** Consecutive failed frames before giving up on the GPU and moving to the CPU. */
const FRAME_ERRORS_BEFORE_FALLBACK = 15;

const CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [9, 10], [10, 11], [11, 12],
  [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

export interface WebcamHandTrackerHandle {
  /**
   * The value thrown for a THROW call that appeared at `throwAt` (a performance.now() time),
   * or null if no hand was seen at all.
   */
  captureThrow(throwAt: number): ThrowValue | null;
}

interface WebcamHandTrackerProps {
  playerLabel: string;
  /** "3" | "2" | "1" | "THROW" while a synchronized countdown is running */
  countdownLabel?: string | null;
  /** Value locked in for this ball (camera capture or keypad) */
  lockedValue?: ThrowValue | null;
  /** Hint along the bottom, e.g. "Not your ball" */
  hint?: string | null;
  /** Show a small "next ball" marker while the previous result is on screen */
  showNextBall?: boolean;
  /** Receives the camera stream (for video chat) once it is live, null when it stops */
  onStream?: (stream: MediaStream | null) => void;
  mirror?: boolean;
}

function cameraErrorText(err: unknown): string {
  const e = err as { name?: string; message?: string };
  switch (e?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera access was blocked. Allow the camera in your browser (the icon in the address bar), then retry.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The camera is busy in another app or browser. Close it there, then retry.';
    case 'OverconstrainedError':
      return 'This camera does not support the requested video mode.';
    case 'InsecureContext':
      return e.message ?? 'Camera needs a secure page.';
    default:
      return `Camera error: ${e?.message || 'could not start the camera'}`;
  }
}

function drawHand(canvas: HTMLCanvasElement | null, video: HTMLVideoElement, lm: NormalizedLandmark[] | undefined) {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!lm) return;
  ctx.fillStyle = '#a3f23d';
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (const [s, e] of CONNECTIONS) {
    ctx.moveTo(lm[s].x * canvas.width, lm[s].y * canvas.height);
    ctx.lineTo(lm[e].x * canvas.width, lm[e].y * canvas.height);
  }
  ctx.stroke();
  for (const pt of lm) {
    ctx.beginPath();
    ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 4, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
}

export const WebcamHandTracker = forwardRef<WebcamHandTrackerHandle, WebcamHandTrackerProps>(
  function WebcamHandTracker(
    { playerLabel, countdownLabel = null, lockedValue = null, hint = null, showNextBall = false, onStream, mirror = true },
    ref
  ) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const cameraTokenRef = useRef(0);
    const samplesRef = useRef<ThrowSample[]>([]);
    const onStreamRef = useRef(onStream);
    useEffect(() => {
      onStreamRef.current = onStream;
    }, [onStream]);

    const [landmarker, setLandmarker] = useState<HandLandmarker | null>(null);
    const [modelError, setModelError] = useState<string | null>(null);
    const [modelAttempt, setModelAttempt] = useState(0);
    const [cameraLive, setCameraLive] = useState(false);
    const [cameraError, setCameraError] = useState<string | null>(null);
    // Live reading for the badge. Only changes re-render (same value = no update).
    const [seen, setSeen] = useState<ThrowValue | null>(null);
    const [handVisible, setHandVisible] = useState(false);

    useImperativeHandle(ref, () => ({
      captureThrow(throwAt: number) {
        return pickThrow(samplesRef.current, throwAt, performance.now());
      },
    }));

    /* ---------- model (shared across mounts) ---------- */
    useEffect(() => {
      let cancelled = false;
      loadHandLandmarker().then(
        (l) => {
          if (!cancelled) setLandmarker(l);
        },
        (err) => {
          console.error('HandLandmarker init error:', err);
          if (!cancelled) {
            setModelError('Could not load hand detection. Check your internet connection, then retry.');
          }
        }
      );
      return () => {
        cancelled = true;
      };
    }, [modelAttempt]);

    /* ---------- camera ---------- */
    const stopStream = useCallback(() => {
      const stream = streamRef.current;
      if (!stream) return;
      streamRef.current = null;
      stream.getTracks().forEach((t) => t.stop());
      if (videoRef.current && videoRef.current.srcObject === stream) videoRef.current.srcObject = null;
      onStreamRef.current?.(null);
    }, []);

    const startCamera = useCallback(async () => {
      // Each call gets a token; a stream that arrives after unmount or a newer call is stopped.
      const token = ++cameraTokenRef.current;
      stopStream();
      try {
        if (!window.isSecureContext) {
          throw {
            name: 'InsecureContext',
            message:
              'The camera only works on a secure page. Open the https:// link of the game (or localhost), not a plain http:// address.',
          };
        }
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('this browser does not support camera access');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
          audio: false,
        });
        if (token !== cameraTokenRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        onStreamRef.current?.(stream);
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          video.muted = true;
          video.setAttribute('playsinline', 'true');
          try {
            await video.play();
          } catch (e) {
            console.warn('Autoplay prevented:', e);
          }
        }
        if (token === cameraTokenRef.current) setCameraLive(true);
      } catch (err) {
        if (token !== cameraTokenRef.current) return;
        console.error('Camera access error:', err);
        setCameraLive(false);
        setCameraError(cameraErrorText(err));
      }
    }, [stopStream]);

    useEffect(() => {
      // Starts asynchronously; state is only set once getUserMedia answers.
      void startCamera();
      return () => {
        cameraTokenRef.current += 1;
        stopStream();
      };
    }, [startCamera, stopStream]);

    /* ---------- detection loop ---------- */
    useEffect(() => {
      if (!landmarker || !cameraLive) return;
      let running = true;
      let active = landmarker;
      let frameErrors = 0;
      let switching = false;
      let lastRun = 0;
      let rafId = 0;

      const loop = () => {
        if (!running) return;
        const video = videoRef.current;
        const now = performance.now();
        if (
          !switching &&
          video &&
          video.readyState >= 2 &&
          video.videoWidth > 0 &&
          now - lastRun >= DETECT_INTERVAL_MS
        ) {
          lastRun = now;
          try {
            const results = active.detectForVideo(video, nextVideoTimestamp(now));
            frameErrors = 0;
            const lm = results.landmarks?.[0];
            drawHand(canvasRef.current, video, lm);
            const buf = samplesRef.current;
            if (lm) {
              const classified = classifyHandGesture(lm, results.handedness?.[0]?.[0]?.score ?? 0.85);
              if (classified.fingerCount !== null) buf.push({ at: now, count: classified.fingerCount });
              setSeen(classified.fingerCount);
              setHandVisible(true);
            } else {
              setSeen(null);
              setHandVisible(false);
            }
            while (buf.length > 0 && now - buf[0].at > SAMPLE_RETENTION_MS) buf.shift();
          } catch (err) {
            frameErrors += 1;
            if (frameErrors === 1) console.warn('detectForVideo frame error:', err);
            if (frameErrors >= FRAME_ERRORS_BEFORE_FALLBACK) {
              switching = true;
              switchToCpu()
                .then((cpu) => {
                  if (!running) return;
                  if (cpu) {
                    active = cpu;
                    frameErrors = 0;
                  } else {
                    setModelError('Hand detection stopped working on this device. Retry, or use the keypad (keys 0-6).');
                  }
                })
                .catch(() => {
                  if (running) setModelError('Hand detection stopped working on this device. Retry, or use the keypad (keys 0-6).');
                })
                .finally(() => {
                  switching = false;
                });
            }
          }
        }
        rafId = requestAnimationFrame(loop);
      };

      rafId = requestAnimationFrame(loop);
      return () => {
        running = false;
        cancelAnimationFrame(rafId);
      };
    }, [landmarker, cameraLive]);

    const retry = () => {
      setModelError(null);
      setCameraError(null);
      setModelAttempt((a) => a + 1);
      void startCamera();
    };

    const errorMessage = cameraError ?? modelError;
    const isModelLoading = !landmarker && !modelError;
    const isThrowCall = countdownLabel === 'THROW';

    return (
      <div className="w-full h-full relative bg-black select-none overflow-hidden" aria-label={`${playerLabel} camera`}>
        <video ref={videoRef} playsInline muted autoPlay className={`w-full h-full object-cover ${mirror ? 'mirror' : ''}`} />
        <canvas ref={canvasRef} className={`absolute inset-0 w-full h-full pointer-events-none ${mirror ? 'mirror' : ''}`} />

        {/* Live reading badge + locked throw (one row, so they never overlap in a narrow box) */}
        <div className="absolute top-2 inset-x-2 z-10 flex flex-wrap items-start justify-between gap-1 pointer-events-none">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-[#ffd60a] border-2 border-black font-num text-[10px] sm:text-[11px] font-black text-black shadow-[2px_2px_0_0_#000] whitespace-nowrap">
            {isModelLoading ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span className="uppercase">Loading hand AI...</span>
              </>
            ) : (
              <>
                <span>{seen !== null ? '👋' : '✋'}</span>
                <span>{seen !== null ? `SEES ${seen}` : handVisible ? 'DETECTING...' : 'SHOW HAND'}</span>
              </>
            )}
          </div>
          {lockedValue !== null && (
            <div className="ml-auto px-2 py-1 bg-[#a3f23d] border-2 border-black font-num text-[11px] font-black text-black shadow-[2px_2px_0_0_#000] whitespace-nowrap">
              LOCKED {lockedValue}
            </div>
          )}
        </div>

        {hint && (
          <div className="absolute inset-x-0 bottom-0 z-10 bg-black/70 text-center text-[11px] font-num font-black uppercase text-white py-1">
            {hint}
          </div>
        )}

        {/* Big countdown: 3 - 2 - 1 - THROW! */}
        {countdownLabel && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
            <div
              className={`${
                isThrowCall ? 'w-28 h-28 sm:w-32 sm:h-32 bg-[#a3f23d] text-black' : 'w-20 h-20 sm:w-24 sm:h-24 bg-[#ff6fb5] text-white'
              } rounded-full border-3 sm:border-4 border-black flex flex-col items-center justify-center font-display font-black shadow-[4px_4px_0_0_#000]`}
            >
              {isThrowCall ? (
                <>
                  <span className="text-2xl sm:text-3xl leading-none">THROW!</span>
                  <span className="font-num text-[9px] sm:text-[10px] leading-none mt-1">HOLD IT</span>
                </>
              ) : (
                <span className="text-4xl sm:text-5xl leading-none">{countdownLabel}</span>
              )}
            </div>
          </div>
        )}

        {/* Between balls: a quiet marker, not a second countdown */}
        {!countdownLabel && showNextBall && (
          <div className="absolute bottom-8 left-1/2 -translate-x-1/2 z-10 px-2 py-0.5 bg-black/70 border border-white/40 font-num text-[10px] font-black uppercase text-white tracking-wider pointer-events-none">
            Next ball coming up...
          </div>
        )}

        {errorMessage && (
          <div className="absolute inset-0 bg-[#f7f1e3] p-4 flex flex-col items-center justify-center text-center z-30 border-3 border-black">
            <AlertCircle className="w-8 h-8 text-[#ff3b30] mb-1" />
            <p className="text-xs font-mono text-black mb-2">{errorMessage}</p>
            <button onClick={retry} className="nb-btn nb-btn--lime nb-btn--sm flex items-center gap-1.5 text-xs py-1 px-2.5">
              <RefreshCw className="w-3 h-3" />
              <span>Retry Camera & AI</span>
            </button>
            <p className="text-[10px] font-num text-black/70 mt-2">No camera? Press keys 0-6 or open the touch keypad.</p>
          </div>
        )}
      </div>
    );
  }
);
