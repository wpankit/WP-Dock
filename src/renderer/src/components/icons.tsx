import type { ReactNode } from 'react'

/** A 20×20 line icon in the text colour, drawn here so the app needs no icon library. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="icon"
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/** A globe: the site in a browser. */
export const GlobeIcon = () => (
  <Icon>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M2.5 10h15" />
    <path d="M10 2.5c2 2.1 3 4.6 3 7.5s-1 5.4-3 7.5c-2-2.1-3-4.6-3-7.5s1-5.4 3-7.5z" />
  </Icon>
)

/** Dashboard panels: wp-admin. */
export const DashboardIcon = () => (
  <Icon>
    <rect x="3" y="3" width="6" height="8" rx="1.2" />
    <rect x="11" y="3" width="6" height="5" rx="1.2" />
    <rect x="11" y="10" width="6" height="7" rx="1.2" />
    <rect x="3" y="13" width="6" height="4" rx="1.2" />
  </Icon>
)

/** A folder: the site's files. */
export const FolderIcon = () => (
  <Icon>
    <path d="M2.5 6A1.5 1.5 0 0 1 4 4.5h3.4l1.8 2H16A1.5 1.5 0 0 1 17.5 8v6.5A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z" />
  </Icon>
)

/** Code brackets: a code editor. */
export const CodeIcon = () => (
  <Icon>
    <path d="M6.5 6 2.5 10l4 4" />
    <path d="M13.5 6l4 4-4 4" />
    <path d="M11.3 4.5 8.7 15.5" />
  </Icon>
)

/** A terminal prompt: the site shell. */
export const TerminalIcon = () => (
  <Icon>
    <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
    <path d="M6 8l2.5 2L6 12" />
    <path d="M10.5 12.5H14" />
  </Icon>
)

/** A cylinder: the database. */
export const DatabaseIcon = () => (
  <Icon>
    <ellipse cx="10" cy="5" rx="6" ry="2.5" />
    <path d="M4 5v10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5" />
    <path d="M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" />
  </Icon>
)
