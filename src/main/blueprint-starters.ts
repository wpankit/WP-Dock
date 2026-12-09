import type { Blueprint } from '../shared/types'

/** Blueprints that come with WP Dock. They can be duplicated and changed, but not edited or deleted. */
export const STARTER_BLUEPRINTS: Blueprint[] = [
  {
    id: 'starter-clean',
    name: 'Clean start',
    description: 'The latest WordPress without the sample post, page and comment, Hello Dolly or Akismet.',
    kind: 'settings',
    builtIn: true,
    createdAt: '',
    settings: { cleanStart: true, permalinks: '/%postname%/' },
  },
  {
    id: 'starter-dev',
    name: 'Plugin & theme development',
    description: 'WP_DEBUG logging to wp-content/debug.log, Query Monitor, and no sample content.',
    kind: 'settings',
    builtIn: true,
    createdAt: '',
    settings: { cleanStart: true, wpDebug: true, plugins: ['query-monitor'], permalinks: '/%postname%/' },
  },
  {
    id: 'starter-woocommerce',
    name: 'WooCommerce store',
    description: 'WooCommerce on the latest WordPress, with 1 GB of PHP memory and no sample content.',
    kind: 'settings',
    builtIn: true,
    createdAt: '',
    settings: {
      cleanStart: true,
      plugins: ['woocommerce'],
      permalinks: '/%postname%/',
      phpLimits: { memoryLimit: '1024M' },
    },
  },
]
