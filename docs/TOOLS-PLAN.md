# WP Dock Tools: build plan

Status: **approved 2026-12-29** with the proposed answers in section 7. Phase 0 is in review (PR #32); Phase 1 is in review, stacked on it. Mockup:
[WP Dock Tools mockup](https://claude.ai/artifact/MLkRhfhsjkwgLoUNusQgDD).

## 1. What we're building, and why

A **Tools** area for the jobs people do while building a WordPress site, inspired by Brello's toolbox
but aimed only at WordPress and web work.

- **Free, all of it.** No Pro tier. WP Dock is for reach, so each tool also becomes a post and a page.
- **Everything runs on the Mac or PC.** Nothing is uploaded. This goes in the README's Privacy section.
- **The edge is tools that know your sites.** Generic utilities are there to fill the drawer, but the
  site tools lead every release and every post.
- **Out of scope:** video, audio, Mac cleanup tools and a PDF suite.

## 2. Features (with IDs)

**Shell (S)**

| ID  | Feature                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------- |
| S1  | Sidebar gets two sections, **Sites** and **Tools**                                                              |
| S2  | Tools home: search by the job (keywords), category chips, Recent and Pinned                                     |
| S3  | One tool frame used by every tool: input → options → preview → result. Originals never change without a preview |
| S4  | A **Tools** tab on each site page, with site tools already set to that site                                     |
| S5  | ⌘K / Ctrl+K palette across tools, sites and actions (start, stop, wp-admin, …)                                  |
| S6  | Drop a file anywhere: images → Convert images, `.json` → JSON, `.sql` / `.wpress` / `.zip` → Import             |
| S7  | **Jobs** list for long work, with progress, cancel and history (not tied to one site)                           |

**Site tools (T)**: each takes a database checkpoint before it changes anything, so AI Changes / Undo works

| ID  | Tool                    | How                                                                                         |
| --- | ----------------------- | ------------------------------------------------------------------------------------------- |
| T1  | Search & replace        | `wp search-replace` (serialized-safe) with `--dry-run` preview per table, then apply        |
| T2  | Serialized data         | Find an option or meta value, show it as JSON, edit, write it back serialized (bundled PHP) |
| T3  | wp-config & salts       | `wp config list/set/delete`, `wp config shuffle-salts`                                      |
| T4  | Cron events             | `wp cron event list/run/delete`, plus "is wp-cron reaching the site?"                       |
| T5  | Optimize site images    | Bundled PHP GD/Imagick → WebP/AVIF, resize, then `wp media regenerate`; runs as a Job       |
| T6  | Hooks & REST routes     | `wp eval` dumps `$wp_filter` and `rest_get_server()->get_routes()`, searchable              |
| T7  | Autoload & transients   | SQL on `wp_options` (size, autoload), `wp transient delete --expired`                       |
| T8  | Translation template    | `wp i18n make-pot` for a chosen plugin or theme                                             |
| T9  | theme.json & block.json | Validate against the WordPress schemas (bundled copies), explain each setting               |
| T10 | Plugin Check            | Installs the official Plugin Check plugin into the site on request, runs `wp plugin check`  |
| T11 | PHP compatibility       | Clones the site onto another PHP version, loads key pages, lists errors and deprecations    |

**Everyday tools (E)**: no site needed

| ID  | Tool             | How                                                                |
| --- | ---------------- | ------------------------------------------------------------------ |
| E1  | JSON             | Format, validate, minify, JSON ↔ CSV (renderer only)               |
| E2  | Base64           | Text and files                                                     |
| E3  | URL encode       | Encode, decode, split a query string                               |
| E4  | Hash             | MD5, SHA-1, SHA-256 of text or a file                              |
| E5  | UUID             | v4 and v7                                                          |
| E6  | JWT decoder      | Header and claims, expiry shown as a date. Decode only, no verify  |
| E7  | Unix time        | Timestamps ↔ dates, with time zones                                |
| E8  | Regex tester     | Runs in bundled PHP (`preg_*`), so matches are exactly WordPress's |
| E9  | Colour converter | Hex, RGB, HSL, OKLCH, plus contrast ratio                          |
| E10 | Compare text     | Line and word diff                                                 |
| E11 | Redirect rules   | 301/302 rules for `.htaccess`, nginx and Caddy                     |
| E12 | Convert images   | WebP, AVIF, PNG, JPEG, resize (bundled PHP GD/Imagick)             |
| E13 | Site icon        | Favicons, apple-touch icon and manifest from one image             |
| E14 | SVG optimizer    | Needs a new dependency (svgo). **Deferred** unless asked for       |

**AI (A)**

| ID  | Feature                                                                                      |
| --- | -------------------------------------------------------------------------------------------- |
| A1  | Site tools are also MCP tools, so Claude can run them (T1 preview + apply, T4, T6, T7 first) |

## 3. How it fits the code

- **Registry:** `src/shared/tools.ts` lists every tool once (id, name, description, categories,
  keywords, `scope: 'site' | 'any'`, icon). Home, search, palette, site tab and drop routing all read it.
- **Renderer:** a new top-level view next to the site view in `App.tsx`; `components/tools/` holds
  `ToolsHome`, `ToolFrame`, `Palette` and one file per tool. `SiteDetail.tsx` gets a `tools` tab.
- **Main:** `src/main/tools/` holds one module per site tool, built on the existing WP-CLI runner,
  `query_database` and checkpoints. Everyday tools that need PHP (E8, E12, E13, T2) call the bundled
  PHP CLI with input on stdin and no network. Pure-JS tools stay in the renderer.
- **Jobs:** `TaskList` (`src/main/tasks.ts`) keeps one finished task per site today. It grows an
  app-level list with cancel, so S7 reuses it rather than adding a second system.
- **No new heavy dependencies.** Bundled PHP 8.3 already has GD with WebP and AVIF, plus Imagick.
  WP-CLI already ships `search-replace`, `i18n`, `cron` and `config`. Only T9 adds small bundled JSON
  schema files.
- **Windows:** every tool goes through PHP, WP-CLI or JS, so all of them ship on Mac and Windows
  together. Each phase adds its tools to the Windows smoke test where it makes sense.

## 4. Roadmap

Each phase is one PR to `main`, one release and one post per tool. A phase is done only when its exit
criteria pass.

| Phase                      | Scope                                                 | Release    | Exit criteria                                                                                                                             |
| -------------------------- | ----------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Shell**               | S1–S5, E1 (JSON) as the first tool to prove the frame | 0.5.0-beta | Sidebar, home, search, chips, Recent/Pinned, site tab and ⌘K work on Mac; Windows CI green                                                |
| **1. Flagship site tools** | T1, T2, T3, T4, A1 (T1, T4)                           | 0.5.0      | T1 dry-run matches the applied result on a test site with serialized data; checkpoint + Undo restores it; all four work on a stopped site |
| **2. Everyday pack**       | E2–E11                                                | 0.5.1      | Each tool has a test with known input/output; regex results match PHP                                                                     |
| **3. Images and Jobs**     | S6, S7, T5, E12, E13                                  | 0.6.0      | 500-image site optimized as a cancellable Job without freezing the UI; originals kept until confirmed                                     |
| **4. Developer checks**    | T6–T11, A1 (T6, T7)                                   | 0.7.0      | Each runs on a fresh site and on a migrated real-world copy without errors                                                                |

Rough size: Phase 0 and 1 are the biggest; 2 is many small pieces; 3 and 4 are medium.

## 5. Quality

- `npm run typecheck`, `format:check` and `build` before every PR; macOS and Windows CI green.
- Tests run in a separate copy of WP Dock with its own data folder and ports, never on real sites.
- Each phase is checked in the running app with screenshots before release, not only by reading code.

## 6. Risks

| Risk                                      | Plan                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| Search & replace damages a database       | Dry run first, checkpoint before apply, Undo button, skip `guid` by default          |
| Long jobs freeze the app                  | All PHP / WP-CLI work runs in child processes; images go through the Jobs list       |
| Plugin Check needs a download             | Ask before installing it into the site; offer to remove it afterwards                |
| PHP compatibility check is slow and fuzzy | It runs on a clone, never the original; label results "found on the pages we loaded" |
| Scope creep from "lots of tools"          | New tool ideas go into this file first, then into a phase                            |

## 7. Decisions

All made (2026-12-29):

- Free only; no video, audio or PDF tools; WordPress-first tools lead.
- Site tools (Phase 1) come before the everyday pack, since they are what nobody else has.
- Plugin Check (T10) installs the plugin into the site on request, rather than bundling it.
- SVG optimizer (E14) is deferred, to avoid adding svgo.
- One release per phase, with Mac and Windows together.
- Recent and pinned tools are per-computer preferences in the window's `localStorage`, not in
  settings.json (Phase 0).
