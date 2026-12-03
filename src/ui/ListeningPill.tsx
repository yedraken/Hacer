// Tiny always-on-top pill near the tray while the voice hotkey is held or the catchphrase was heard.
export function ListeningPill() {
  return (
    <div className="flex h-dvh items-center justify-center bg-transparent">
      <div className="flex items-center gap-2 rounded-full bg-[#1b2a4a] px-4 py-2 text-[13px] font-medium text-[#fbfaf6] shadow-lg">
        <span className="size-2.5 rounded-full bg-[#ff6b5b] motion-safe:animate-[mic-pulse_1s_ease-in-out_infinite]" />
        Listening…
      </div>
    </div>
  );
}
