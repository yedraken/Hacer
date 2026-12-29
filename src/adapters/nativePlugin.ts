// JS side of the app's own Android plugin (native/android/kotlin/TriageNativePlugin.kt).
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface QueuedCapture {
  id: string;
  text: string;
  source: 'voice' | 'typed';
}

export interface TriageNativePlugin {
  /** Catchphrase foreground service (on-device Vosk). */
  startWake(o: { phrase: string }): Promise<void>;
  stopWake(): Promise<void>;
  /** Persistent quick-capture notification with an inline text field (spec §9). */
  setQuickCapture(o: { enabled: boolean }): Promise<void>;
  /** Text captured natively (catchphrase, notification) awaiting a durable local save. */
  pendingCaptures(): Promise<{ items: QueuedCapture[] }>;
  acknowledgeCapture(o: { id: string }): Promise<void>;
  /** Opens the phone's calendar app with a new event filled in (Samsung Calendar, Google Calendar…). */
  addToCalendar(o: { title: string; description: string; begin: number; end: number; allDay: boolean }): Promise<void>;
  /** Shares a file (e.g. the .ics export) through Android's share sheet. */
  shareFile(o: { name: string; mime: string; content: string; encoding?: 'base64' }): Promise<void>;
  /** Reset level 2: cancel alarms and notifications, clear native stores and queues. */
  resetNative(): Promise<void>;
  biometricStatus(): Promise<{ available: boolean }>;
  biometricVerify(o: { reason: string }): Promise<{ ok: boolean; error?: string }>;
  /** Nag mode (D33): can this app show full-screen alarms? */
  fullScreenStatus(): Promise<{ granted: boolean }>;
  openFullScreenSettings(): Promise<void>;
  /** Location reminders (D32). */
  setGeofences(o: { items: { id: string; path: string; title: string; lat: number; lng: number; radius: number }[] }): Promise<void>;
  currentLocation(): Promise<{ lat: number; lng: number } | null>;
  backgroundLocationStatus(): Promise<{ granted: boolean }>;
  openAppSettings(): Promise<void>;
  /** Google sign-in for Drive sync via Play services; returns a short-lived access token. */
  googleAuthorize(o: { scope: string }): Promise<{ accessToken: string }>;
  /** Loopback OAuth for Google Desktop OAuth clients on Android (works without SHA-1). */
  oauthLoopback(o: { url: string; port: number }): Promise<{ code: string; state: string }>;
  /** Active backup file sync via Android Storage Access Framework (persisted read+write URI). */
  pickSyncFile(): Promise<{ uri: string; name: string }>;
  createSyncFile(o: { name?: string }): Promise<{ uri: string; name: string }>;
  readSyncFile(o: { uri: string }): Promise<{ content: string }>;
  writeSyncFile(o: { uri: string; content: string }): Promise<void>;
  /** Snapshot the home-screen widget reads (spec §9). */
  updateWidget(o: { json: string }): Promise<void>;
  /** Periodic Android WorkManager background sync & widget refresh. */
  scheduleBackgroundSync(o: { intervalMinutes: number; wifiOnly: boolean }): Promise<void>;
  addListener(event: 'capture' | 'command' | 'backgroundSync', cb: () => void): Promise<PluginListenerHandle>;

  // ---- calendar (§4.1): CalendarContract ----
  listCalendars(): Promise<{ calendars: { id: number; name: string; account: string; color: number }[] }>;
  calendarUpsert(o: { calendarId: number; eventId: number | null; title: string; description: string; begin: number; end: number; allDay: boolean; rrule: string | null; alertMin: number | null; timeZone: string }): Promise<{ eventId: number }>;
  calendarDelete(o: { eventId: number }): Promise<void>;
  calendarInstances(o: { begin: number; end: number }): Promise<{ events: { id: number; title: string; begin: number; end: number; allDay: boolean }[] }>;
  calendarGet(o: { eventId: number }): Promise<{ exists: boolean; permitted?: boolean; title?: string; begin?: number; end?: number; allDay?: boolean }>;

  // ---- reminders (A20) and digests (A11): AlarmManager, re-registered after reboot ----
  scheduleReminders(o: { items: { id: string; path: string; title: string; body: string; at: number; nag?: boolean }[]; insistent: boolean; hideOnLockScreen: boolean }): Promise<void>;
  /** Timers: counting down on the lock screen, then ringing, with the app closed. Replaces the whole list. */
  scheduleTimers(o: { items: { ref: string; path: string; title: string; start: number; end: number }[]; ring: boolean; hideOnLockScreen: boolean }): Promise<void>;
  scheduleDigests(o: { digests: { id: string; name: string; time: string; days: number[]; type: string; enabled: boolean }[] }): Promise<void>;
  /** "Alarms & reminders" permission (Android 12+). */
  exactAlarmStatus(): Promise<{ granted: boolean }>;
  openExactAlarmSettings(): Promise<void>;
  /** Commands from notification buttons and the widget while the app was closed. */
  drainCommands(): Promise<{ items: { type: 'done' | 'snooze' | 'tomorrow' | 'pushUndone' | 'skip' | 'timerMore' | 'timerStop'; path?: string; minutes?: number; at: number }[] }>;

  // ---- A16 / A22 ----
  sendEmail(o: { subject: string; body: string; attachment?: { name: string; mime: string; content: string } }): Promise<void>;
  shareText(o: { text: string; title?: string }): Promise<void>;
  /** A12.1: current Wi-Fi name (needs location permission while in use). */
  wifiName(): Promise<{ ssid: string | null }>;
}

export const TriageNative = registerPlugin<TriageNativePlugin>('TriageNative');
