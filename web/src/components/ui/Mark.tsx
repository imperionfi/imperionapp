/** Five spikes on one level line: the crown, and the rate that does not move. */
export function Mark({ className = "" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 40 40" aria-hidden fill="currentColor">
      <path d="M4 25 5.500 12 10 19.500 12.500 7.500 17 18.500 20 2 23 18.500 27.500 7.500 30 19.500 34.500 12 36 25zM4 29h32v6H4z" />
    </svg>
  );
}
