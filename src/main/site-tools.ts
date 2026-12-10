import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Site } from '../shared/types'
import { dataPath, sitePaths } from './paths'
import { wpCli } from './services/php'
import type { SiteManager } from './sites'

/*
 * Site tools for AI apps: a site's own WordPress abilities (the Abilities API that came with
 * WordPress 6.9, which plugins use to describe what they can do), and scaffolding for new plugins,
 * blocks, themes and test setups. Both run through WP-CLI with the site's own PHP and database.
 */

const MARK = '@@WPDOCK@@'

/** Run a PHP file with WP-CLI's eval-file on a site (its database started if needed) and read the JSON it prints after MARK. */
async function evalJson(m: SiteManager, site: Site, script: string, php: string, args: string[], timeoutMs = 120_000) {
  const file = dataPath('wp-scripts', script)
  mkdirSync(path.dirname(file), { recursive: true })
  if (!existsSync(file) || readFileSync(file, 'utf8') !== php) writeFileSync(file, php)
  const res = await m.exclusive(site.id, () =>
    m.withDb(site, () =>
      wpCli({ sitePath: site.path, php: site.php, mysql: site.mysql, timeoutMs }, ['eval-file', file, ...args], false),
    ),
  )
  const at = res.stdout.lastIndexOf(MARK)
  if (at === -1) {
    const why = (res.stderr || res.stdout).trim().split('\n').slice(-3).join(' ')
    throw new Error(`WordPress didn't answer${why ? `: ${why}` : ''}`)
  }
  return JSON.parse(
    res.stdout
      .slice(at + MARK.length)
      .trim()
      .split('\n')[0],
  ) as Record<string, unknown>
}

// ---- abilities -----------------------------------------------------------------------------------

const AS_ADMIN = `
function wpdock_as_admin( $login ) {
	$user = $login ? get_user_by( 'login', $login ) : false;
	if ( ! $user ) {
		$admins = get_users( array( 'role' => 'administrator', 'number' => 1, 'orderby' => 'ID' ) );
		$user   = $admins ? $admins[0] : false;
	}
	if ( $user ) {
		wp_set_current_user( $user->ID );
	}
}
`

const LIST_ABILITIES = `<?php
// WP Dock: this site's abilities (WordPress Abilities API), as JSON. Args: [admin login].
${AS_ADMIN}
$wpdock_out = array( 'available' => function_exists( 'wp_get_abilities' ) );
if ( $wpdock_out['available'] ) {
	wpdock_as_admin( isset( $args[0] ) ? $args[0] : '' );
	$wpdock_out['abilities'] = array();
	foreach ( wp_get_abilities() as $ability ) {
		$ann = (array) $ability->get_meta_item( 'annotations', array() );
		$in  = $ability->get_input_schema();
		$out = $ability->get_output_schema();
		$wpdock_out['abilities'][] = array(
			'name'          => $ability->get_name(),
			'label'         => $ability->get_label(),
			'description'   => $ability->get_description(),
			'category'      => method_exists( $ability, 'get_category' ) ? $ability->get_category() : null,
			'readonly'      => isset( $ann['readonly'] ) ? $ann['readonly'] : null,
			'destructive'   => isset( $ann['destructive'] ) ? $ann['destructive'] : null,
			'idempotent'    => isset( $ann['idempotent'] ) ? $ann['idempotent'] : null,
			'input_schema'  => $in ? $in : null,
			'output_schema' => $out ? $out : null,
		);
	}
}
echo "\\n${MARK}" . wp_json_encode( $wpdock_out ) . "\\n";
`

const RUN_ABILITY = `<?php
// WP Dock: run one ability as the site's admin. Args: <name> <input JSON file or ""> [admin login].
${AS_ADMIN}
$wpdock_out = array();
if ( ! function_exists( 'wp_get_ability' ) ) {
	$wpdock_out['error'] = 'no-api';
} else {
	wpdock_as_admin( isset( $args[2] ) ? $args[2] : '' );
	$wpdock_name  = (string) $args[0];
	$wpdock_input = null;
	if ( ! empty( $args[1] ) && is_readable( $args[1] ) ) {
		$wpdock_input = json_decode( (string) file_get_contents( $args[1] ), true );
	}
	if ( ! wp_has_ability( $wpdock_name ) ) {
		$wpdock_out['error'] = 'unknown';
	} else {
		$wpdock_result = wp_get_ability( $wpdock_name )->execute( $wpdock_input );
		if ( is_wp_error( $wpdock_result ) ) {
			$wpdock_out['error']   = $wpdock_result->get_error_message();
			$wpdock_out['code']    = $wpdock_result->get_error_code();
			$wpdock_data           = $wpdock_result->get_error_data();
			if ( $wpdock_data ) {
				$wpdock_out['data'] = $wpdock_data;
			}
		} else {
			$wpdock_out['result'] = $wpdock_result;
		}
	}
}
echo "\\n${MARK}" . wp_json_encode( $wpdock_out ) . "\\n";
`

const NO_API =
  "This site's WordPress has no Abilities API. It came with WordPress 6.9; update WordPress (update_wordpress) to use abilities."

export async function listAbilities(m: SiteManager, site: Site) {
  const out = await evalJson(m, site, 'list-abilities.php', LIST_ABILITIES, [site.admin.user || ''])
  if (!out.available) throw new Error(NO_API)
  return out.abilities as unknown[]
}

export async function runAbility(m: SiteManager, site: Site, name: string, input: unknown, timeoutMs: number) {
  if (!/^[a-z0-9-]+\/[a-z0-9-/]+$/i.test(name)) throw new Error('Ability names look like "namespace/ability-name"')
  let inputFile = ''
  if (input !== undefined && input !== null) {
    const json = JSON.stringify(input)
    if (json.length > 1_000_000) throw new Error('The input is too large (over 1 MB)')
    inputFile = path.join(os.tmpdir(), `wpdock-ability-${randomBytes(6).toString('hex')}.json`)
    writeFileSync(inputFile, json, { mode: 0o600 })
  }
  try {
    const out = await evalJson(
      m,
      site,
      'run-ability.php',
      RUN_ABILITY,
      [name, inputFile, site.admin.user || ''],
      timeoutMs,
    )
    if (out.error === 'no-api') throw new Error(NO_API)
    if (out.error === 'unknown') throw new Error(`This site has no ability called ${name}; list_abilities shows them`)
    if (out.error) {
      const detail = out.data ? ` (${JSON.stringify(out.data).slice(0, 500)})` : ''
      throw new Error(`${String(out.error)}${out.code ? ` [${String(out.code)}]` : ''}${detail}`)
    }
    return out.result ?? null
  } finally {
    if (inputFile) rmSync(inputFile, { force: true })
  }
}

// ---- scaffolding ---------------------------------------------------------------------------------

export const SCAFFOLD_KINDS = ['plugin', 'block', 'block_theme', 'child_theme', 'plugin_tests', 'theme_tests'] as const
export type ScaffoldKind = (typeof SCAFFOLD_KINDS)[number]

export interface ScaffoldOptions {
  kind: ScaffoldKind
  slug: string
  name?: string
  /** child_theme: the parent theme's folder name (default: the active theme). */
  parent?: string
  /** block: the block name's namespace (default: the slug). */
  namespace?: string
  activate?: boolean
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/
const titleOf = (slug: string) => slug.replace(/-+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
/** Safe inside a PHP or CSS block comment, on one line. */
const oneLine = (s: string) =>
  s
    .replace(/[\r\n]+/g, ' ')
    .replace(/\*\//g, '* /')
    .trim()
    .slice(0, 80)

function filesUnder(root: string, dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.push(path.relative(root, p))
    }
  }
  walk(dir)
  return out.sort()
}

function writeTree(dir: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), body)
  }
}

function blockFiles(slug: string, name: string, ns: string): Record<string, string> {
  const block = `${ns}/${slug}`
  const title = oneLine(name)
  return {
    [`${slug}.php`]: `<?php
/**
 * Plugin Name:       ${title}
 * Description:       A block made with WP Dock. Edit block.json, index.js, render.php and style.css; there's no build step.
 * Version:           0.1.0
 * Requires at least: 6.5
 * Requires PHP:      7.4
 * License:           GPL-2.0-or-later
 * Text Domain:       ${slug}
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action(
	'init',
	function () {
		register_block_type( __DIR__ );
	}
);
`,
    'block.json':
      JSON.stringify(
        {
          $schema: 'https://schemas.wp.org/trunk/block.json',
          apiVersion: 3,
          name: block,
          version: '0.1.0',
          title,
          category: 'widgets',
          icon: 'smiley',
          description: `${title}, a block made with WP Dock.`,
          attributes: { message: { type: 'string', default: `Hello from ${title}` } },
          supports: { html: false, color: { background: true, text: true }, spacing: { padding: true } },
          textdomain: slug,
          editorScript: 'file:./index.js',
          style: 'file:./style.css',
          render: 'file:./render.php',
        },
        null,
        '\t',
      ) + '\n',
    'index.js': `/**
 * The editor side of the ${title} block. Plain JavaScript using WordPress's wp.* globals, so there's
 * nothing to build; index.asset.php lists the scripts it needs. The preview comes from render.php.
 */
( function ( blocks, element, blockEditor, components, serverSideRender, i18n ) {
	var el = element.createElement;
	var __ = i18n.__;

	blocks.registerBlockType( ${JSON.stringify(block)}, {
		edit: function ( props ) {
			return el(
				element.Fragment,
				null,
				el(
					blockEditor.InspectorControls,
					null,
					el(
						components.PanelBody,
						{ title: __( 'Settings', ${JSON.stringify(slug)} ) },
						el( components.TextControl, {
							__nextHasNoMarginBottom: true,
							label: __( 'Message', ${JSON.stringify(slug)} ),
							value: props.attributes.message,
							onChange: function ( value ) {
								props.setAttributes( { message: value } );
							},
						} )
					)
				),
				el(
					'div',
					blockEditor.useBlockProps(),
					el( serverSideRender, { block: ${JSON.stringify(block)}, attributes: props.attributes } )
				)
			);
		},
	} );
} )( window.wp.blocks, window.wp.element, window.wp.blockEditor, window.wp.components, window.wp.serverSideRender, window.wp.i18n );
`,
    'index.asset.php': `<?php return array(
	'dependencies' => array( 'wp-blocks', 'wp-element', 'wp-block-editor', 'wp-components', 'wp-server-side-render', 'wp-i18n' ),
	'version'      => '0.1.0',
);
`,
    'render.php': `<?php
/**
 * Renders the ${title} block, on the site and in the editor's preview.
 *
 * @var array    $attributes The block's attributes.
 * @var string   $content    Its inner content (none for this block).
 * @var WP_Block $block      The block.
 */
?>
<p <?php echo get_block_wrapper_attributes(); ?>>
	<?php echo esc_html( isset( $attributes['message'] ) ? $attributes['message'] : '' ); ?>
</p>
`,
    'style.css': `/* ${title}: styles for the site and the editor. */
.wp-block-${block.replace('/', '-')} {
	border-left: 4px solid currentColor;
	padding-left: 1em;
}
`,
  }
}

function blockThemeFiles(slug: string, name: string): Record<string, string> {
  const title = oneLine(name)
  const header = '<!-- wp:template-part {"slug":"header","area":"header","tagName":"header"} /-->'
  const footer = '<!-- wp:template-part {"slug":"footer","area":"footer","tagName":"footer"} /-->'
  const main = (inner: string) =>
    `${header}\n\n<!-- wp:group {"tagName":"main","layout":{"type":"constrained"}} -->\n<main class="wp-block-group">${inner}</main>\n<!-- /wp:group -->\n\n${footer}\n`
  return {
    'style.css': `/*
Theme Name: ${title}
Description: A block theme made with WP Dock.
Version: 0.1.0
Requires at least: 6.5
Requires PHP: 7.4
License: GNU General Public License v2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html
Text Domain: ${slug}
*/
`,
    'theme.json':
      JSON.stringify(
        {
          $schema: 'https://schemas.wp.org/trunk/theme.json',
          version: 3,
          settings: {
            appearanceTools: true,
            layout: { contentSize: '720px', wideSize: '1200px' },
            color: {
              palette: [
                { slug: 'base', color: '#ffffff', name: 'Base' },
                { slug: 'contrast', color: '#16181d', name: 'Contrast' },
                { slug: 'accent', color: '#1f6f6b', name: 'Accent' },
              ],
            },
            typography: {
              fontFamilies: [
                {
                  slug: 'system',
                  name: 'System',
                  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
                },
              ],
            },
          },
          styles: {
            color: { background: 'var:preset|color|base', text: 'var:preset|color|contrast' },
            typography: { fontFamily: 'var:preset|font-family|system', lineHeight: '1.6' },
            spacing: { padding: { left: '24px', right: '24px' } },
            elements: { link: { color: { text: 'var:preset|color|accent' } } },
          },
          templateParts: [
            { name: 'header', title: 'Header', area: 'header' },
            { name: 'footer', title: 'Footer', area: 'footer' },
          ],
        },
        null,
        '\t',
      ) + '\n',
    'templates/index.html': main(`
<!-- wp:query {"queryId":1,"query":{"perPage":10,"pages":0,"offset":0,"postType":"post","order":"desc","orderBy":"date","inherit":true}} -->
<div class="wp-block-query"><!-- wp:post-template -->
<!-- wp:post-title {"isLink":true} /-->

<!-- wp:post-excerpt /-->
<!-- /wp:post-template -->

<!-- wp:query-pagination -->
<!-- wp:query-pagination-previous /-->

<!-- wp:query-pagination-numbers /-->

<!-- wp:query-pagination-next /-->
<!-- /wp:query-pagination -->

<!-- wp:query-no-results -->
<!-- wp:paragraph -->
<p>Nothing here yet.</p>
<!-- /wp:paragraph -->
<!-- /wp:query-no-results --></div>
<!-- /wp:query -->
`),
    'templates/singular.html': main(`
<!-- wp:post-title {"level":1} /-->

<!-- wp:post-content {"layout":{"type":"constrained"}} /-->
`),
    'templates/404.html': main(`
<!-- wp:heading {"level":1} -->
<h1 class="wp-block-heading">Page not found</h1>
<!-- /wp:heading -->

<!-- wp:search {"label":"Search","buttonText":"Search"} /-->
`),
    'parts/header.html': `<!-- wp:group {"layout":{"type":"flex","justifyContent":"space-between"}} -->
<div class="wp-block-group"><!-- wp:site-title /-->

<!-- wp:navigation /--></div>
<!-- /wp:group -->
`,
    'parts/footer.html': `<!-- wp:group {"layout":{"type":"constrained"}} -->
<div class="wp-block-group"><!-- wp:paragraph {"align":"center"} -->
<p class="has-text-align-center">Made with WordPress</p>
<!-- /wp:paragraph --></div>
<!-- /wp:group -->
`,
  }
}

/** Make a new plugin, block, theme or test setup on a site; returns where it is and its files. */
export async function scaffold(m: SiteManager, site: Site, o: ScaffoldOptions) {
  if (!SCAFFOLD_KINDS.includes(o.kind)) throw new Error(`kind must be one of ${SCAFFOLD_KINDS.join(', ')}`)
  const slug = String(o.slug ?? '').trim()
  if (!SLUG.test(slug))
    throw new Error('The slug is the folder name: lowercase letters, digits and dashes, e.g. "my-plugin"')
  const name = oneLine(o.name || titleOf(slug)) || titleOf(slug)
  const wpRoot = sitePaths(site.path).public
  const content = path.join(wpRoot, 'wp-content')
  const forPlugin = ['plugin', 'block', 'plugin_tests'].includes(o.kind)
  const dir = path.join(content, forPlugin ? 'plugins' : 'themes', slug)
  const testsFor = o.kind === 'plugin_tests' || o.kind === 'theme_tests'
  if (testsFor && !existsSync(dir))
    throw new Error(`There's no ${forPlugin ? 'plugin' : 'theme'} folder called ${slug}`)
  if (!testsFor && existsSync(dir))
    throw new Error(`wp-content/${forPlugin ? 'plugins' : 'themes'}/${slug} already exists`)
  const before = testsFor ? new Set(filesUnder(wpRoot, dir)) : new Set<string>()

  const wp = async (args: string[]) => {
    const res = await m.exclusive(site.id, () =>
      m.withDb(site, () =>
        wpCli({ sitePath: site.path, php: site.php, mysql: site.mysql, timeoutMs: 120_000 }, args, false),
      ),
    )
    if (res.code !== 0)
      throw new Error((res.stderr || res.stdout).trim().split('\n').slice(-3).join(' ') || `wp ${args[0]} failed`)
    return res.stdout.trim()
  }

  let next = ''
  switch (o.kind) {
    case 'plugin':
      await wp(['scaffold', 'plugin', slug, `--plugin_name=${name}`, '--skip-tests'])
      next = 'Add tests to it with kind "plugin_tests".'
      break
    case 'block': {
      const ns = String(o.namespace || slug).trim()
      if (!SLUG.test(ns)) throw new Error('The namespace is lowercase letters, digits and dashes')
      writeTree(dir, blockFiles(slug, name, ns))
      next = `Insert it in the editor as "${name}". For JSX or npm packages, switch it to @wordpress/scripts later.`
      break
    }
    case 'block_theme':
      writeTree(dir, blockThemeFiles(slug, name))
      next = 'Edit theme.json, templates/ and parts/, or in the Site Editor (Appearance → Editor).'
      break
    case 'child_theme': {
      const parent = String(o.parent || (await wp(['option', 'get', 'stylesheet']))).trim()
      if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(parent) || !existsSync(path.join(content, 'themes', parent))) {
        throw new Error(`There's no theme folder called ${parent} to be the parent`)
      }
      await wp(['scaffold', 'child-theme', slug, `--parent_theme=${parent}`, `--theme_name=${name}`])
      next = `It inherits everything from ${parent}; add templates or styles to override.`
      break
    }
    case 'plugin_tests':
    case 'theme_tests':
      await wp(['scaffold', o.kind === 'plugin_tests' ? 'plugin-tests' : 'theme-tests', slug, '--ci=github'])
      next =
        `To run them, open the site's shell (WP Dock → Site shell) in the ${forPlugin ? 'plugin' : 'theme'} folder and run ` +
        `bash bin/install-wp-tests.sh ${site.db.name}_tests root root 127.0.0.1:${site.ports.db} latest, then phpunit ` +
        '(it needs PHPUnit from Composer, and Subversion for the WordPress test library).'
      break
  }

  let activated = false
  if (o.activate && !testsFor) {
    await wp([forPlugin ? 'plugin' : 'theme', 'activate', slug])
    activated = true
  }
  const files = filesUnder(wpRoot, dir).filter((f) => !before.has(f))
  return { kind: o.kind, folder: dir, files, activated, next }
}
