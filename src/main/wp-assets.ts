import { mkdirSync, writeFileSync } from 'node:fs'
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
`

export function installMuPlugin(sitePath: string): void {
  const dir = path.join(sitePaths(sitePath).public, 'wp-content', 'mu-plugins')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'wpdock-login.php'), LOGIN_MU_PLUGIN)
}
