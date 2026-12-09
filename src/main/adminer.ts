/**
 * The PHP page WP Dock serves at adminer.localhost: Adminer, signed in to a site's local MySQL server
 * (127.0.0.1 only) automatically.
 *
 * WP Dock opens `/?wpdock_port=<the site's MySQL port>&db=<its database>`. On that first request the page
 * fills in Adminer's login form itself; Adminer signs in and redirects to its own signed-in address
 * (`?server=…&username=…&db=…`), and the session carries on from there. Adminer copies any parameter it
 * doesn't know into that redirect, so the page takes `wpdock_port` out of the request first, and only signs
 * in when there's no `username` yet. Without both, every signed-in page would sign in and redirect again,
 * forever.
 *
 * No imports, so it can be checked on its own.
 */
export function adminerIndexPhp(adminerPhp: string, user: string, password: string): string {
  return `<?php
// WP Dock wrapper around Adminer: signs in to a site's local MySQL server (127.0.0.1 only) automatically.
namespace {
  function adminer_object() {
    class WPDockAdminer extends \\Adminer\\Adminer {
      function name() { return 'WP Dock'; }
      function login($login, $password) { return true; }
      function verifyLoginToken() { return false; }
    }
    return new WPDockAdminer();
  }
  $wpdock_port = isset( $_GET['wpdock_port'] ) ? (int) $_GET['wpdock_port'] : 0;
  if ( $wpdock_port > 0 && $wpdock_port < 65536 && empty( $_POST ) && ! isset( $_GET['username'] ) ) {
    $_POST['auth'] = array(
      'driver' => 'server', 'server' => '127.0.0.1:' . $wpdock_port,
      'username' => ${JSON.stringify(user)}, 'password' => ${JSON.stringify(password)},
      'db' => isset( $_GET['db'] ) ? (string) $_GET['db'] : '', 'permanent' => 1,
    );
    // Adminer's post-login redirect keeps the rest of the request's query string.
    $_SERVER['REQUEST_URI'] = rtrim( preg_replace( '~(?<=[?&])wpdock_port=[^&]*(&|$)~', '', $_SERVER['REQUEST_URI'] ), '?&' );
  }
  include ${JSON.stringify(adminerPhp)};
}
`
}
