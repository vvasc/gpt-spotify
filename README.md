# spotify-playlist (CLI)

Create a Spotify playlist from a single GPT prompt.

## Requirements

- Node.js 22+
- A Spotify app (Client ID/Secret): https://developer.spotify.com/dashboard
- An OpenAI API key (`OPENAI_API_KEY`)

## Setup

1. Install dependencies:
   - `npm install`
2. Configure env:
   - `cp .env.example .env`
   - Fill in `OPENAI_API_KEY`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`
3. In your Spotify app settings, add this Redirect URI (must match exactly):
   - `http://127.0.0.1:8888/callback`

## Run

Interactive (asks for a prompt):

- `npm run playlist`

Non-interactive:

- `npm run playlist -- --prompt "late-night synthwave, moody, driving" --count 25`

Public playlist + open it after creation:

- `npm run playlist -- --prompt "upbeat brazilian funk for the gym" --public --open`

Auto-replace missing tracks (retries GPT with stricter Spotify constraints):

- `npm run playlist -- --prompt "late-night synthwave, moody, driving" --auto-replace`
- `npm run playlist -- --prompt "late-night synthwave, moody, driving" --auto-replace --auto-replace-retries 3`

Generate tracks only (no Spotify calls):

- `npm run playlist -- --prompt "sad indie for rainy days" --dry-run`

See all options:

- `npm run playlist -- --help`

## First-time Spotify login

On first run (or with `--force-login`), the CLI will open a browser to authorize Spotify and start a small local callback server for the Redirect URI. A refresh token is cached at:

- `~/.config/spotify-playlist/token.json` (or `$XDG_CONFIG_HOME/spotify-playlist/token.json`)

Spotify scopes requested:

- `playlist-modify-private`
- `playlist-modify-public`

Delete the cached token:

- `npm run playlist -- --logout`
- To authenticate before generating tracks (fail fast): `npm run playlist -- --login-first`
- To re-authorize (e.g. after changing scopes): `npm run playlist -- --force-login`

## Build (optional)

Build to `dist/`:

- `npm run build`

Run the built CLI:

- `node dist/cli.js --prompt "..." --count 25`

## Tests

- `npm test`
- `npm run typecheck`

## Optional: install as a command

From this repo directory:

- `npm link`
- Then run: `spotify-playlist --prompt "..." --count 25`
