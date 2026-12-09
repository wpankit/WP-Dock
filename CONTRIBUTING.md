# Contributing to WP Dock

Thanks for helping. Bug reports, ideas, documentation fixes and code are all welcome.

## Reporting bugs and asking for features

- Search the [existing issues](https://github.com/wpankit/WP-Dock/issues) first; a thumbs-up on an
  existing issue helps more than a duplicate.
- Use the **Bug report** or **Feature request** form when you
  [open an issue](https://github.com/wpankit/WP-Dock/issues/new/choose). For bugs, the WP Dock and
  macOS versions, the site's web server, PHP and MySQL versions, and the relevant log lines (from the
  site's **Logs** tab or **Help → Show WP Dock Data in Finder → logs**) make problems much quicker to
  fix.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md), not in an issue.

## Setting up the project

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the full guide. In short:

```bash
git clone https://github.com/wpankit/WP-Dock.git
cd WP-Dock
nvm use
npm install
npm run vendor   # about 10 minutes the first time
npm run dev
```

If you also use an installed copy of WP Dock, run your development copy with its own data folder and
ports (`WPDOCK_DATA_DIR`), as described in
[Running a second copy](docs/DEVELOPMENT.md#running-a-second-copy), so the two don't share sites or
fight over ports.

## Making a change

1. For anything bigger than a small fix, open an issue first to agree on the approach.
2. Fork the repository and create a branch from `main`.
3. Keep the change focused: one fix or feature per pull request.
4. Before you push, run:

   ```bash
   npm run typecheck
   npm run format
   npm run build
   ```

   CI runs the type check, the Prettier check and the build on every pull request.
5. Try the change in the running app. There's no automated test suite yet, so describe in the pull
   request what you tried: which web servers, PHP and MySQL versions, and whether you created,
   started, stopped, imported or migrated a site.
6. Update the [README](README.md) when you change what users see, and add a line under
   **Unreleased** in [CHANGELOG.md](CHANGELOG.md).

## Guidelines

- **TypeScript and Prettier.** The code is strict TypeScript, formatted by Prettier with the
  settings in `.prettierrc.json` (no semicolons, single quotes, 120 columns).
- **The UI only talks to the main process through `window.wpdock`.** Add new abilities as typed
  methods in `src/shared/types.ts`, `src/preload/index.ts` and an `ipcMain` handler in
  `src/main/index.ts`.
- **Never touch what isn't WP Dock's.** WP Dock only stops processes it started, only writes inside
  its own folders and the site folders, and only reads other apps' data (such as Local's) without
  changing it. Keep it that way.
- **Servers listen on this Mac only.** Anything new that opens a port binds to 127.0.0.1 (or ::1).
- **Never commit binaries.** Everything in `vendor/` comes from the scripts in `scripts/`. If you
  add or update a bundled component, pin its version in `scripts/binaries.json`, verify its checksum
  where one is published, and update `resources/THIRD_PARTY_NOTICES.md`.
- **Don't copy code from closed-source apps.** Code from open-source projects is fine when its
  license is compatible with the GPL; say where it came from in the pull request.
- **Write for users.** Messages in the app should say what happened and what to do next, in plain
  words.

## License of contributions

WP Dock is licensed under the [GNU GPL, version 2 or later](LICENSE). By submitting a pull request,
you agree that your contribution is licensed under the same terms.

## Code of Conduct

Everyone taking part in this project is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
