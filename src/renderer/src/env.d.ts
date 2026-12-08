import type { WpDockApi } from '../../shared/types'

declare global {
  interface Window {
    wpdock: WpDockApi
  }
}

export {}
