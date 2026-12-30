/** Wording that depends on the system WP Dock runs on (macOS, or the Windows beta). */
export const isWin = window.wpdock.platform === 'win32'
export const FILE_MANAGER = isWin ? 'File Explorer' : 'Finder'
export const TERMINAL = isWin ? 'PowerShell' : 'Terminal'
export const THIS_COMPUTER = isWin ? 'this PC' : 'this Mac'
/** The command palette's shortcut, as shown on keys. */
export const PALETTE_KEY = isWin ? 'Ctrl K' : '⌘K'
/** Where WP Dock's icon lives: the macOS menu bar, or the Windows notification area. */
export const MENU_BAR = isWin ? 'notification area' : 'menu bar'
