// Hold-to-talk rules shared by every voice entry point. Spec v2 §5.2.
export const HOLD_MIN_MS = 400;
export const HOLD_WARN_MS = 55_000;
export const HOLD_MAX_MS = 60_000;
export const CANCEL_SLIDE_PX = 48;
export const SILENCE_STOP_MS = 2_000; // Android tile only (§7.2)

export type HoldOutcome = 'tap' | 'record' | 'cancel';

export function classifyHold(durationMs: number, slidOff: boolean): HoldOutcome {
  if (slidOff) return 'cancel';
  if (durationMs < HOLD_MIN_MS) return 'tap';
  return 'record';
}

export function isEmptyTranscript(s: string | null | undefined): boolean {
  return !s || s.trim().length === 0;
}
