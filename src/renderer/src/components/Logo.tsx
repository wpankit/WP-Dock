/** WP Dock mark: stacked containers on a pier. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#14b8a6" />
      <rect x="7" y="8" width="8" height="6" rx="1.5" fill="#0d1b2a" />
      <rect x="17" y="8" width="8" height="6" rx="1.5" fill="#f97316" />
      <rect x="7" y="16" width="18" height="6" rx="1.5" fill="#0d1b2a" />
      <path d="M5 25.5h22" stroke="#0d1b2a" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}
