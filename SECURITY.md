# Security policy

## Supported versions

Security fixes go into the latest release. Please update to the
[latest version](https://github.com/wpankit/WP-Dock/releases/latest) before reporting.

## Reporting a vulnerability

Please **don't** report security problems in public issues, pull requests or discussions.

Report them privately through GitHub instead:
**[Report a vulnerability](https://github.com/wpankit/WP-Dock/security/advisories/new)**
(the repository's **Security** tab → **Report a vulnerability**). Only the maintainers can see it.

Please include:

- the WP Dock version and macOS version
- what an attacker could do, and what they need first (for example, another app running on the same
  Mac, or a web page open in the browser)
- steps to reproduce, or a proof of concept
- any fix or mitigation you have in mind

You'll get a reply as soon as the maintainers can look at it. Once a fix is released, the advisory is
published with credit to you, unless you'd rather stay anonymous.

## Scope

WP Dock is a local development tool, so it's built around one trust boundary: **only you, on your own
Mac, should be able to control your sites.** Reports that are especially useful:

- A web page, another device on the network, or another user on the same Mac being able to reach a
  site, the router's admin API, Mailpit, Adminer or the AI tools' control socket
- Bypassing the one-click login token, or using it more than once
- The AI tools (MCP connector) doing more than documented: writing through `query_database`, deleting
  sites, or reaching paths or hosts outside a site through `run_wp_cli`
- WP Dock stopping, changing or reading-and-changing processes or files that aren't its own
- Downloaded PHP or MySQL versions being swapped for something else
- Problems with the local HTTPS certificate authority, such as its private key being readable by
  others

Out of scope: weaknesses in WordPress, plugins or themes themselves; the fixed `root`/`root` database
login (the database only listens on 127.0.0.1); and Gatekeeper warnings on releases that aren't
notarized yet.
