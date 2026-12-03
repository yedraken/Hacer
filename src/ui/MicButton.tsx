import { useRef, useState } from 'react';
import { CANCEL_SLIDE_PX, HOLD_WARN_MS } from '../core';
import { ICON, Loader2, Mic } from './icons';
import type { VoiceState } from './useVoice';

/** Hold to talk; slide more than 48px away before letting go to cancel. */
export function MicButton({ state, elapsed, onPress, onRelease, size = 'md' }: { state: VoiceState; elapsed: number; onPress: () => void; onRelease: (slidOff: boolean) => void; size?: 'md' | 'lg' }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const [slid, setSlid] = useState(false);
  const listening = state === 'listening';
  const dim = size === 'lg' ? 'size-20' : 'size-12';
  return (
    <button
      type="button"
      aria-label={listening ? 'Listening. Let go to add, slide away to cancel' : 'Hold to talk'}
      aria-pressed={listening}
      data-testid="mic"
      className={`relative grid ${dim} shrink-0 touch-none select-none place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-ink ${listening ? 'text-pen-red' : 'text-ink hover:bg-paper-2'} ${slid ? 'opacity-40' : ''}`}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY };
        setSlid(false);
        onPress();
      }}
      onPointerMove={(e) => start.current && setSlid(Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > CANCEL_SLIDE_PX)}
      onPointerUp={(e) => {
        if (!start.current) return;
        const off = Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > CANCEL_SLIDE_PX;
        start.current = null;
        setSlid(false);
        onRelease(off);
      }}
      onPointerCancel={() => {
        start.current = null;
        setSlid(false);
        onRelease(true);
      }}
    >
      {listening && <span aria-hidden className={`absolute inset-1 rounded-full border-2 border-pen-red motion-safe:animate-[mic-pulse_1s_ease-in-out_infinite] ${elapsed >= HOLD_WARN_MS ? 'motion-safe:[animation-duration:0.4s]' : ''}`} />}
      {state === 'transcribing' ? <Loader2 {...ICON} className="animate-spin" /> : <Mic size={size === 'lg' ? 32 : ICON.size} strokeWidth={ICON.strokeWidth} />}
    </button>
  );
}

export const formatElapsed = (ms: number) => `0:${String(Math.floor(ms / 1000)).padStart(2, '0')}`;
