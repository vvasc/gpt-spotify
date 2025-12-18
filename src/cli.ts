#!/usr/bin/env node
import dotenv from "dotenv";
import chalk from "chalk";
import { Command, InvalidOptionArgumentError } from "commander";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  DEFAULT_OPENAI_MODEL,
  DEFAULT_SPOTIFY_REDIRECT_URI,
  addTracksToPlaylist,
  createSpotifyPlaylist,
  deleteCachedToken,
  getSpotifyAccessToken,
  getTokenCachePath,
  openaiCreatePlaylist,
  openInBrowser,
  parseRemovalSelection,
  requireEnv,
  searchTrackUris,
} from "./core.js";

dotenv.config({ quiet: true });

type CliOptions = {
  prompt?: string;
  count?: number;
  name?: string;
  public?: boolean;
  private?: boolean;
  open?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  model?: string;
  loginFirst?: boolean;
  forceLogin?: boolean;
  logout?: boolean;
};

function parseCount(value: string): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) {
    throw new InvalidOptionArgumentError("Count must be a number");
  }
  return n;
}

function validateCount(count: number): void {
  if (!Number.isFinite(count) || count <= 0 || count > 200) {
    throw new InvalidOptionArgumentError("--count must be a number between 1 and 200");
  }
}

function printHeading(label: string): void {
  console.log(chalk.bold.cyan(label));
}

function printPlaylist({
  name,
  description,
  tracks,
}: {
  name: string;
  description: string;
  tracks: string[];
}): void {
  const idxWidth = String(tracks.length).length;
  console.log(`${chalk.bold.cyan("Playlist:")} ${chalk.bold(name)}`);
  if (description) {
    console.log(`${chalk.bold.cyan("Description:")} ${description}`);
  }
  console.log(`${chalk.bold.cyan("Tracks:")} ${chalk.dim(`(${tracks.length})`)}`);
  for (let i = 0; i < tracks.length; i++) {
    const n = String(i + 1).padStart(idxWidth, " ");
    console.log(`${chalk.dim(`${n}.`)} ${tracks[i]}`);
  }
}

async function run(options: CliOptions): Promise<void> {
  const count = options.count ?? 25;
  validateCount(count);

  const cachePath = getTokenCachePath();
  if (options.logout) {
    const deleted = deleteCachedToken(cachePath);
    console.log(deleted ? chalk.green("Logged out (token deleted).") : chalk.yellow("No token to delete."));
    return;
  }

  const willUseSpotify = !options.dryRun;
  const shouldLoginFirst = Boolean(options.loginFirst || options.forceLogin);
  let spotifyClientId: string | null = null;
  let spotifyClientSecret: string | null = null;
  let spotifyRedirectUri: string | null = null;
  let accessToken: string | null = null;

  if (willUseSpotify && shouldLoginFirst) {
    spotifyClientId = requireEnv("SPOTIFY_CLIENT_ID");
    spotifyClientSecret = requireEnv("SPOTIFY_CLIENT_SECRET");
    spotifyRedirectUri = process.env.SPOTIFY_REDIRECT_URI || DEFAULT_SPOTIFY_REDIRECT_URI;

    printHeading("\nAuthorizing Spotify...");
    accessToken = await getSpotifyAccessToken({
      clientId: spotifyClientId,
      clientSecret: spotifyClientSecret,
      redirectUri: spotifyRedirectUri,
      cachePath,
      forceLogin: Boolean(options.forceLogin),
    });
  }

  const rl = createInterface({ input, output });
  try {
    const prompt =
      options.prompt || (await rl.question("Describe the playlist you want (prompt): "));
    if (!prompt || !String(prompt).trim()) throw new Error("Missing prompt");

    const apiKey = process.env.OPENAI_API_KEY || process.env.CHATGPT_API_KEY || null;
    if (!apiKey) throw new Error("Missing OPENAI_API_KEY (or CHATGPT_API_KEY)");

    const model = options.model || process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;

    printHeading("\nGenerating track list with OpenAI...\n");
    const playlistSpec = await openaiCreatePlaylist({
      apiKey,
      model,
      prompt: String(prompt).trim(),
      count,
    });

    const playlistName = (options.name && options.name.trim()) || playlistSpec.name;
    const playlistDescription = playlistSpec.description || "";
    let tracks = playlistSpec.tracks.slice(0);

    printPlaylist({ name: playlistName, description: playlistDescription, tracks });

    if (!options.yes) {
      const remove = await rl.question(
        "\nRemove any tracks? (e.g. 2,5-7) or press Enter to keep all: "
      );
      const toRemove = parseRemovalSelection(remove, tracks.length);
      if (toRemove.length > 0) {
        tracks = tracks.filter((_, idx) => !toRemove.includes(idx + 1));
        console.log(chalk.dim(`Kept ${tracks.length} tracks.`));
      }
    }

    if (options.dryRun) {
      console.log(chalk.yellow("\n--dry-run enabled, not creating playlist."));
      return;
    }

    if (!options.yes) {
      const ok = await rl.question(
        `\nCreate Spotify playlist with ${tracks.length} tracks? (Y/n) `
      );
      if (String(ok || "").trim().toLowerCase().startsWith("n")) {
        console.log(chalk.yellow("Cancelled."));
        return;
      }
    }

    const isPublic = options.private ? false : Boolean(options.public);

    spotifyClientId ||= requireEnv("SPOTIFY_CLIENT_ID");
    spotifyClientSecret ||= requireEnv("SPOTIFY_CLIENT_SECRET");
    spotifyRedirectUri ||= process.env.SPOTIFY_REDIRECT_URI || DEFAULT_SPOTIFY_REDIRECT_URI;

    let spotifyAccessToken: string;
    if (accessToken) {
      spotifyAccessToken = accessToken;
    } else {
      printHeading("\nAuthorizing Spotify...");
      spotifyAccessToken = await getSpotifyAccessToken({
        clientId: spotifyClientId,
        clientSecret: spotifyClientSecret,
        redirectUri: spotifyRedirectUri,
        cachePath,
        forceLogin: Boolean(options.forceLogin),
      });
      accessToken = spotifyAccessToken;
    }

    printHeading("\nCreating playlist on Spotify...");
    const playlist = await createSpotifyPlaylist({
      accessToken: spotifyAccessToken,
      name: playlistName,
      description: playlistDescription,
      isPublic,
    });

    printHeading("Searching tracks on Spotify...");
    const { uris, notFound } = await searchTrackUris({ accessToken: spotifyAccessToken, tracks });

    console.log(
      chalk.dim(`Found ${uris.length}/${tracks.length} tracks. Adding to playlist...`)
    );
    await addTracksToPlaylist({ accessToken: spotifyAccessToken, playlistId: playlist.id, uris });

    const playlistUrl = playlist?.external_urls?.spotify ?? null;

    console.log(chalk.green("\nDone ✅"));
    console.log(`${chalk.bold.cyan("Playlist:")} ${playlist.name}`);
    if (playlistUrl) console.log(`${chalk.bold.cyan("Open:")} ${chalk.underline(playlistUrl)}`);
    if (notFound.length > 0) {
      console.log(chalk.yellow(`\nNot found (${notFound.length}):`));
      for (const t of notFound) console.log(chalk.yellow(`- ${t}`));
    }

    if (options.open && playlistUrl) {
      openInBrowser(playlistUrl);
    }
  } finally {
    rl.close();
  }
}

const program = new Command()
  .name("spotify-playlist")
  .description("Create a Spotify playlist from a single GPT prompt.")
  .option("-p, --prompt <prompt>", "GPT prompt that describes the playlist")
  .option("-c, --count <number>", "Number of tracks to request (1-200)", parseCount, 25)
  .option("--name <name>", "Override playlist name (default: from GPT)")
  .option("--public", "Create as public playlist (default: private)")
  .option("--private", "Create as private playlist (default)")
  .option("--open", "Open playlist in browser after creation")
  .option("--dry-run", "Only print the tracks, do not create playlist")
  .option("-y, --yes", "Skip confirmation prompts")
  .option("--model <model>", `OpenAI model (default: ${DEFAULT_OPENAI_MODEL})`)
  .option("--login-first", "Authorize Spotify before asking for the prompt")
  .option("--force-login", "Ignore cached Spotify token and login again")
  .option("--logout", "Delete cached Spotify refresh token and exit")
  .showHelpAfterError()
  .showSuggestionAfterError()
  .addHelpText(
    "after",
    `\nEnv vars:\n  OPENAI_API_KEY (or CHATGPT_API_KEY)\n  OPENAI_MODEL (optional)\n  SPOTIFY_CLIENT_ID\n  SPOTIFY_CLIENT_SECRET\n  SPOTIFY_REDIRECT_URI (optional, default: ${DEFAULT_SPOTIFY_REDIRECT_URI})\n`
  )
  .action(async (opts) => {
    await run(opts as CliOptions);
  });

program.parseAsync(process.argv).catch((e: any) => {
  console.error(chalk.red("\nError:"), e?.message || e);
  if (e?.details) console.error("Details:", JSON.stringify(e.details, null, 2));
  process.exitCode = 1;
});
