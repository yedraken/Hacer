// Hand-drawn checkbox with a 48px touch target around a 22px box.
export function Checkbox({ checked, onToggle, label, accent, small }: { checked: boolean; onToggle: () => void; label: string; accent?: boolean; small?: boolean }) {
  const box = small ? 18 : 22;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      data-testid="complete"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className="group -m-1 grid size-12 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-ink"
    >
      <svg width={box} height={box} viewBox="0 0 24 24" aria-hidden className={accent ? 'text-hl-ink dark:text-hl' : 'text-ink'}>
        {accent && <rect x="1" y="2" width="22" height="20" rx="5" className="fill-hl dark:fill-transparent" opacity="0.9" />}
        <path d="M3.2 3.6 C 9 2.6, 15 3.1, 20.6 3.3 C 21 9, 20.8 15, 20.5 20.6 C 15 21.2, 9 20.9, 3.4 20.7 C 2.9 15, 3.1 9, 3.2 3.6 Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path
          d="M6.5 12.5 L 10.5 16.5 L 18.5 6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={checked ? 'opacity-100' : 'opacity-0 group-hover:opacity-30'}
        />
      </svg>
    </button>
  );
}
