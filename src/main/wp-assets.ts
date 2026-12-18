import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { sitePaths } from './paths'

/**
 * Must-use plugin installed into every WP Dock site. It powers one-click wp-admin login: the app
 * writes a random, single-use token to <site>/conf/.login-token (outside the web root) and opens
 * /?wpdock_login=<token>. The token file is deleted on first use and expires after 60 seconds.
 */
const LOGIN_MU_PLUGIN = `<?php
/**
 * Plugin Name: WP Dock one-click login
 * Description: Lets the WP Dock desktop app log you into wp-admin with a single-use token. Installed by WP Dock; safe to delete if you move this site elsewhere.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'init', function () {
	if ( empty( $_GET['wpdock_login'] ) ) {
		return;
	}
	$file = dirname( ABSPATH ) . '/conf/.login-token';
	if ( ! is_readable( $file ) ) {
		return;
	}
	$data = json_decode( (string) file_get_contents( $file ), true );
	@unlink( $file ); // single use, whatever happens next
	if ( ! is_array( $data ) || empty( $data['token'] ) || time() > (int) ( $data['expires'] ?? 0 ) ) {
		return;
	}
	if ( ! hash_equals( (string) $data['token'], (string) wp_unslash( $_GET['wpdock_login'] ) ) ) {
		return;
	}
	$user = ! empty( $data['user'] ) ? get_user_by( 'login', $data['user'] ) : false;
	if ( ! $user ) {
		$admins = get_users( array( 'role' => 'administrator', 'number' => 1, 'orderby' => 'ID' ) );
		$user   = $admins ? $admins[0] : false;
	}
	if ( ! $user ) {
		return;
	}
	wp_set_current_user( $user->ID );
	wp_set_auth_cookie( $user->ID, true );
	wp_safe_redirect( admin_url() );
	exit;
}, 1 );

// Windows doesn't resolve *.localhost names (macOS does), so requests WordPress makes to a WP Dock
// address (cron, Site Health, the theme and plugin editors' checks) are sent to this computer directly.
if ( 'Windows' === PHP_OS_FAMILY && defined( 'CURLOPT_RESOLVE' ) ) {
	add_action( 'http_api_curl', function ( $handle, $args, $url ) {
		$host = (string) wp_parse_url( $url, PHP_URL_HOST );
		if ( '.localhost' !== substr( $host, -10 ) ) {
			return;
		}
		$port = wp_parse_url( $url, PHP_URL_PORT );
		if ( ! $port ) {
			$port = 'https' === wp_parse_url( $url, PHP_URL_SCHEME ) ? 443 : 80;
		}
		curl_setopt( $handle, CURLOPT_RESOLVE, array( $host . ':' . $port . ':127.0.0.1' ) );
	}, 10, 3 );
}
`

export function installMuPlugin(sitePath: string): void {
  const dir = path.join(sitePaths(sitePath).public, 'wp-content', 'mu-plugins')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'wpdock-login.php'), LOGIN_MU_PLUGIN)
}

/**
 * Must-use plugin installed while a site has a share link (see share.ts). For requests to the link's
 * host only, it serves WordPress at the public https:// address: home and siteurl, redirects, and the
 * local address in the page (links WordPress stored in posts and settings). Logins and wp-admin are
 * turned away there; the router does that too, this is the second lock. Other requests, from this
 * Mac, are untouched. The link's details are in <site>/conf/.share.json, outside the web root.
 */
const SHARE_MU_PLUGIN = `<?php
/**
 * Plugin Name: WP Dock share link
 * Description: Shows this site at the temporary public link WP Dock opened for it, with logging in turned off there. Installed by WP Dock while the site is shared and removed when sharing stops; safe to delete.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

( static function () {
	$file = dirname( ABSPATH ) . '/conf/.share.json';
	if ( empty( $_SERVER['HTTP_HOST'] ) || ! is_readable( $file ) ) {
		return;
	}
	$share = json_decode( (string) file_get_contents( $file ), true );
	if ( ! is_array( $share ) || empty( $share['host'] ) || empty( $share['local'] ) ) {
		return;
	}
	if ( strtolower( (string) $_SERVER['HTTP_HOST'] ) !== strtolower( (string) $share['host'] ) ) {
		return;
	}

	// No logging in over the link: wp-login.php, wp-admin (other than the two front-end endpoints),
	// XML-RPC and WP Dock's own one-click login.
	$root   = realpath( ABSPATH );
	$script = realpath( (string) ( $_SERVER['SCRIPT_FILENAME'] ?? '' ) );
	$rel    = ( $root && $script && 0 === strpos( $script, $root . DIRECTORY_SEPARATOR ) ) ? substr( $script, strlen( $root ) + 1 ) : '';
	$admin  = 0 === strpos( $rel, 'wp-admin/' ) && ! in_array( $rel, array( 'wp-admin/admin-ajax.php', 'wp-admin/admin-post.php' ), true );
	if ( $admin || in_array( $rel, array( 'wp-login.php', 'xmlrpc.php' ), true ) || isset( $_GET['wpdock_login'] ) ) {
		http_response_code( 403 );
		header( 'Content-Type: text/html; charset=utf-8' );
		header( 'Cache-Control: no-store' );
		echo '<!doctype html><meta charset="utf-8"><title>Not available</title><p style="font:16px system-ui,sans-serif;margin:3em">Logging in isn&#8217;t available on a share link.</p>';
		exit;
	}

	$public = 'https://' . strtolower( (string) $share['host'] );
	$_SERVER['HTTPS']       = 'on';
	$_SERVER['SERVER_PORT'] = '443';
	$to_public = static function () use ( $public ) {
		return $public;
	};
	add_filter( 'option_home', $to_public, 99 );
	add_filter( 'option_siteurl', $to_public, 99 );

	$from = array();
	$to   = array();
	foreach ( (array) $share['local'] as $local ) {
		$local = rtrim( (string) $local, '/' );
		if ( ! preg_match( '#^https?://[^/]+$#', $local ) ) {
			continue;
		}
		$from[] = $local;
		$to[]   = $public;
		$from[] = str_replace( '/', '\\\\/', $local );
		$to[]   = str_replace( '/', '\\\\/', $public );
	}
	foreach ( (array) $share['local'] as $local ) {
		$bare   = preg_replace( '#^https?:#', '', rtrim( (string) $local, '/' ) );
		$from[] = $bare;
		$to[]   = '//' . $share['host'];
	}
	$swap = static function ( $text ) use ( $from, $to ) {
		return is_string( $text ) ? str_replace( $from, $to, $text ) : $text;
	};
	add_filter( 'wp_redirect', $swap, 99 );
	ob_start(
		static function ( $out ) use ( $swap ) {
			foreach ( headers_list() as $h ) {
				if ( 0 === stripos( $h, 'content-type:' ) && ! preg_match( '#text/|json|xml|javascript#i', $h ) ) {
					return $out;
				}
			}
			return $swap( $out );
		}
	);
} )();
`

export interface ShareFile {
  /** The link's host, e.g. `bright-words.trycloudflare.com`. */
  host: string
  /** The site's local addresses (http and https), replaced by the link in pages. */
  local: string[]
}

const muPluginsDir = (sitePath: string) => path.join(sitePaths(sitePath).public, 'wp-content', 'mu-plugins')
const shareFile = (sitePath: string) => path.join(sitePaths(sitePath).conf, '.share.json')

export function writeShareFile(sitePath: string, share: ShareFile): void {
  mkdirSync(sitePaths(sitePath).conf, { recursive: true })
  writeFileSync(shareFile(sitePath), JSON.stringify(share), { mode: 0o600 })
}

export function installShareMuPlugin(sitePath: string): void {
  mkdirSync(muPluginsDir(sitePath), { recursive: true })
  writeFileSync(path.join(muPluginsDir(sitePath), 'wpdock-share.php'), SHARE_MU_PLUGIN)
}

/** Remove the share file and the share mu-plugin. */
export function removeShareFiles(sitePath: string): void {
  rmSync(shareFile(sitePath), { force: true })
  rmSync(path.join(muPluginsDir(sitePath), 'wpdock-share.php'), { force: true })
}
