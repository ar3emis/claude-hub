# Claude Hub: working on this code

This folder is the source of the installed Claude Hub app and is public on GitHub. The owner changes it from more than one computer.

1. Before editing: `git pull --rebase --autostash origin main`.
2. After every finished change: `node scripts/hub.js ship -m "What changed"`. It merges GitHub's changes, tests, checks for private information, builds, pushes, and installs the app on this computer. A change is done only when this has succeeded and `node scripts/hub.js status` shows the new `installedCommit` (about 30 seconds later).
3. If ship reports a conflict, merge both sides so that neither computer's change is lost, then ship again.

- Never commit anything personal: names, emails, paths, project names, chat text, account details. Use neutral examples in code, comments and tests. If the leak check stops a commit, fix the text; never skip the check with `--no-verify`.
- `.gitignore` lists what is published. Everything else in this folder is private and stays local.
- Never stop processes by a name or text pattern. Restart the Hub only through `hub.js`: Claude chats keep running through it.
- Tests in `scripts/hub.js` are offline. `test/smoke.js`, `auto.js`, `cross.js` and `swarm.js` use real accounts and quota.
- User data is in `%APPDATA%\ClaudeHub`. Tests must use a throwaway folder through `CLAUDEHUB_DATA`.

The pinned GitHub chat (`src/engine/keeper.js`) publishes finished changes that a chat left behind for 8 minutes. It is a safety net: still ship your own changes.
