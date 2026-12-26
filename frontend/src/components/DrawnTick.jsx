/* A tick that draws itself once, when something has been sent, saved or joined. */
export function DrawnTick({ className = "w-4 h-4", delay = 0 }) {
  return (
    <svg viewBox="0 0 24 24" className={`lib-tick ${className}`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 12.5l5 5L19.5 7" pathLength="1" style={delay ? { animationDelay: `${delay}ms` } : undefined} />
    </svg>
  );
}
