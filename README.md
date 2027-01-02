# Claude Hub

A Windows desktop app that runs Claude Code chats from several signed-in accounts in one window, side by side.

- Chats in sections with their own folders, pinned chats, scheduled chats, a review page for finished videos and pictures
- **Auto** picks the account and the model for each message from the quota that is left and when it resets
- Chats keep running while the app restarts or updates
- Ultracode with live cards for each subagent, forks, and delegation between accounts
- GPT (Codex app), Gemini (Antigravity) and Cursor as extra chat AIs
- Dictation on your own computer (optional)

An independent project, not made or endorsed by Anthropic. It drives the official Claude Code command line with your own sign-ins, and reads plan usage from the same service Claude Code uses. Check that your use fits the terms of each service you sign in to.

## Install (Windows 11)

You need Node.js, Git, the GitHub CLI and [Claude Code](https://code.claude.com/docs/en/setup). In PowerShell:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
winget install GitHub.cli
irm https://claude.ai/install.ps1 | iex
```

Open a new PowerShell window, then:

```powershell
gh auth login
gh repo clone ar3emis/claude-hub
cd claude-hub
node scripts/hub.js install
```

Claude Hub starts and is in the Start menu. Add your accounts with **Accounts > +**.

`gh auth login` is only needed to publish changes. Without it, use `git clone https://github.com/ar3emis/claude-hub.git`.

Dictation and the voice companion (optional, needs Python 3.10 to 3.13 and about 3.5 GB, or about 13 GB with an NVIDIA card for Hindi and Bengali speech): `node scripts/hub.js voice`

The voice companion (Settings > Voice companion, off until you switch it on) listens without a wake word, answers aloud in a natural voice (Phonon 31M, six to choose from, on your PC), understands Hindi and Bengali and answers in them in the same voice (a few seconds slower to start the first time; the speaking model, OmniVoice, has non-commercial CC BY-NC weights), writes to your chats and does things itself: apps you have connected, files, the command line, the web, and any app on the screen, in the background: your mouse stays yours. Speech is turned into text on your PC; the text of what is said near the microphone goes to Claude while it is on.

## Render on your other computer

Link two computers once (Computers panel) and each can use the other like a rented render machine. A chat (or you) sends a Blender, Unreal, ffmpeg, Python or Node job with its project folder; only changed files travel, it renders over there, and the results arrive while it works. Jobs run one at a time, survive a Hub update, and need that computer to be on with Claude Hub open and Tailscale connected. Switch it off per computer with "Let my other computers render on this one".

    node farm.js status
    node farm.js run --root <project> --out <results> -- blender -b {root}/scene.blend -o {out}/frame_ -a

## Updates

The app checks this repository every half hour, builds a new version and installs it when nobody is using the computer. This is on by default only on the repository owner's computers. Everyone else can turn it on in **Settings > More > Updates from GitHub**.

On the owner's computers there is also a pinned **GitHub** chat. The app looks at the source folder every two minutes; when finished changes were left unpublished, or an update failed, it asks that chat to check and publish them. It uses no quota while there is nothing to do, and you can talk to it like any other chat.

## Changing the app

Open a chat in the cloned folder and ask for the change, or edit it yourself. Then:

```powershell
node scripts/hub.js ship -m "What changed"
```

This gets the latest changes from GitHub, runs the tests, checks for private information, builds, pushes and installs. Only the owner can push here. Everyone else is welcome to open an issue, or a pull request from a fork.

You can also ask the pinned **GitHub** chat for a change, or ask it what changed recently.

## Your data

Accounts, chats and settings are in `%APPDATA%\ClaudeHub`, and sign-ins are in Claude Code's own folders in your home folder. None of it is in this repository. A check before every commit looks for logins, email addresses, home folders and the words in `%APPDATA%\ClaudeHub\private-words.txt`. Names for dictation go in `voice-words.txt` in the same folder, one per line; `Name = sounds like, or this` also corrects what was heard.

## License

MIT, see `LICENSE`. `src/renderer/vendor` contains PDF.js and a Word viewer under their own licenses, included there.
