import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
export const DEFAULT_SPOTIFY_REDIRECT_URI = "http://127.0.0.1:8888/callback";
export const SPOTIFY_SCOPES = [
  "playlist-modify-private",
  "playlist-modify-public",
] as const;

export type PlaylistSpec = {
  name: string;
  description: string;
  tracks: string[];
};

export type FetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} env var`);
  return value;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function openInBrowser(url: string): void {
  try {
    if (process.platform === "darwin") {
      spawn("open", [url], { stdio: "ignore", detached: true }).unref();
      return;
    }
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], {
        stdio: "ignore",
        detached: true,
      }).unref();
      return;
    }
    spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
  } catch {
    // ignore (we still print the URL)
  }
}

export function parseRemovalSelection(
  inputText: string,
  max: number
): number[] {
  const trimmed = String(inputText || "").trim();
  if (!trimmed) return [];

  const selections = new Set<number>();
  const parts = trimmed.split(",").map((p) => p.trim());
  for (const part of parts) {
    if (!part) continue;
    const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      for (let n = Math.min(start, end); n <= Math.max(start, end); n++) {
        if (n >= 1 && n <= max) selections.add(n);
      }
      continue;
    }

    const n = Number(part);
    if (Number.isFinite(n) && n >= 1 && n <= max) selections.add(n);
  }

  return Array.from(selections).sort((a, b) => a - b);
}

async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

export function stripCodeFences(text: string): string {
  const trimmed = String(text || "").trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```[a-zA-Z]*\n?/, "")
    .replace(/```[\s]*$/, "")
    .trim();
}

export function normalizeTrackText(text: string): string {
  return String(text || "")
    .trim()
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ");
}

export function parseOpenAIPlaylist(content: string): PlaylistSpec {
  const cleaned = stripCodeFences(content);
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const maybeJson = start >= 0 && end >= 0 ? cleaned.slice(start, end + 1) : "";

  let parsed: any;
  try {
    parsed = JSON.parse(maybeJson || cleaned);
  } catch {
    parsed = null;
  }

  if (!parsed || typeof parsed !== "object") {
    const err: any = new Error("Could not parse JSON from OpenAI response");
    err.details = { content: cleaned };
    throw err;
  }

  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  const description =
    typeof parsed.description === "string" ? parsed.description.trim() : "";
  const tracks = Array.isArray(parsed.tracks) ? parsed.tracks : [];

  const normalizedTracks = tracks
    .map((t: any) => normalizeTrackText(String(t ?? "")))
    .filter(Boolean)
    .filter((t: string) => /^.+?\s*-\s*.+$/.test(t));

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const t of normalizedTracks) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(t);
  }

  if (!name || deduped.length === 0) {
    const err: any = new Error("OpenAI response missing required fields");
    err.details = { parsed };
    throw err;
  }

  return { name, description, tracks: deduped };
}

export function parseOpenAITracks(content: string): string[] {
  const cleaned = stripCodeFences(content);
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const maybeJson = start >= 0 && end >= 0 ? cleaned.slice(start, end + 1) : "";

  let parsed: any;
  try {
    parsed = JSON.parse(maybeJson || cleaned);
  } catch {
    parsed = null;
  }

  if (!parsed) {
    const err: any = new Error("Could not parse JSON from OpenAI response");
    err.details = { content: cleaned };
    throw err;
  }

  const tracks = Array.isArray(parsed)
    ? parsed
    : parsed && Array.isArray(parsed.tracks)
    ? parsed.tracks
    : [];

  const normalizedTracks = tracks
    .map((t: any) => normalizeTrackText(String(t ?? "")))
    .filter(Boolean)
    .filter((t: string) => /^.+?\s*-\s*.+$/.test(t));

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const t of normalizedTracks) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(t);
  }

  if (deduped.length === 0) {
    const err: any = new Error("OpenAI response missing tracks");
    err.details = { parsed };
    throw err;
  }

  return deduped;
}

export async function openaiCreatePlaylist({
  apiKey,
  model,
  prompt,
  count,
  fetchFn = fetch,
}: {
  apiKey: string;
  model: string;
  prompt: string;
  count: number;
  fetchFn?: FetchFn;
}): Promise<PlaylistSpec> {
  const messages = [
    {
      role: "system",
      content:
        "You are a music curator. Return ONLY valid JSON with keys: name (string), description (string), tracks (array of strings). " +
        'Each track must be formatted exactly as "Artist - Title". No markdown, no code fences.',
    },
    {
      role: "user",
      content:
        `Create a Spotify playlist based on this prompt:\n\n` +
        `${prompt}\n\n` +
        `Requirements:\n` +
        `- Return exactly ${count} tracks.\n` +
        `- Avoid duplicates.\n`,
    },
  ];

  const res = await fetchFn("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.8,
      response_format: { type: "json_object" },
    }),
  });

  const json = await readJson(res);
  if (!res.ok) {
    const err: any = new Error(`OpenAI API error ${res.status}`);
    err.details = json;
    throw err;
  }

  const content =
    json &&
    json.choices &&
    json.choices[0] &&
    json.choices[0].message &&
    typeof json.choices[0].message.content === "string"
      ? json.choices[0].message.content
      : "";

  return parseOpenAIPlaylist(content);
}

export async function openaiCreateTracks({
  apiKey,
  model,
  prompt,
  count,
  fetchFn = fetch,
}: {
  apiKey: string;
  model: string;
  prompt: string;
  count: number;
  fetchFn?: FetchFn;
}): Promise<string[]> {
  const messages = [
    {
      role: "system",
      content:
        "You are a music curator. Return ONLY valid JSON with key: tracks (array of strings). " +
        'Each track must be formatted exactly as "Artist - Title". No markdown, no code fences.',
    },
    {
      role: "user",
      content:
        `Create a list of tracks based on this prompt:\n\n` +
        `${prompt}\n\n` +
        `Requirements:\n` +
        `- Return exactly ${count} tracks.\n` +
        `- Avoid duplicates.\n`,
    },
  ];

  const res = await fetchFn("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.8,
      response_format: { type: "json_object" },
    }),
  });

  const json = await readJson(res);
  if (!res.ok) {
    const err: any = new Error(`OpenAI API error ${res.status}`);
    err.details = json;
    throw err;
  }

  const content =
    json &&
    json.choices &&
    json.choices[0] &&
    json.choices[0].message &&
    typeof json.choices[0].message.content === "string"
      ? json.choices[0].message.content
      : "";

  return parseOpenAITracks(content);
}

function basicAuthHeader(id: string, secret: string): string {
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

export function getTokenCachePath(): string {
  const base =
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "spotify-playlist", "token.json");
}

function loadCachedRefreshToken(cachePath: string): string | null {
  try {
    const raw = fs.readFileSync(cachePath, "utf8");
    const json: any = JSON.parse(raw);
    if (json && typeof json.refresh_token === "string" && json.refresh_token) {
      return json.refresh_token;
    }
  } catch {
    // ignore
  }
  return null;
}

function saveCachedRefreshToken(cachePath: string, refreshToken: string): void {
  const dir = path.dirname(cachePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    cachePath,
    JSON.stringify({ refresh_token: refreshToken }, null, 2) + "\n",
    { mode: 0o600 }
  );
}

export function deleteCachedToken(cachePath: string): boolean {
  try {
    fs.unlinkSync(cachePath);
    return true;
  } catch {
    return false;
  }
}

export async function spotifyTokenRequest({
  clientId,
  clientSecret,
  bodyParams,
  fetchFn = fetch,
  retries = 1,
}: {
  clientId: string;
  clientSecret: string;
  bodyParams: Record<string, string>;
  fetchFn?: FetchFn;
  retries?: number;
}): Promise<any> {
  const url = "https://accounts.spotify.com/api/token";

  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(clientId, clientSecret),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(bodyParams),
    });

    const json = await readJson(res);
    if (!res.ok) {
      if (res.status === 429 && attempt < retries) {
        const retryAfter = Number(res.headers.get("retry-after") || "1");
        await sleep(Math.max(1, retryAfter) * 1000);
        continue;
      }

      const err: any = new Error(`Spotify token error ${res.status}`);
      err.details = json;
      throw err;
    }

    return json;
  }

  throw new Error("Spotify token: too many retries");
}

export async function spotifyApiFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {},
  {
    fetchFn = fetch,
    retries = 2,
  }: {
    fetchFn?: FetchFn;
    retries?: number;
  } = {}
): Promise<any> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetchFn(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (res.status === 429 && attempt < retries) {
      const retryAfter = Number(res.headers.get("retry-after") || "1");
      await sleep(Math.max(1, retryAfter) * 1000);
      continue;
    }

    const json = await readJson(res);
    if (!res.ok) {
      const err: any = new Error(`Spotify API error ${res.status} on ${url}`);
      err.details = json;
      throw err;
    }
    return json;
  }

  throw new Error("Spotify API: too many retries");
}

function buildSpotifyAuthorizeUrl({
  clientId,
  redirectUri,
  state,
  showDialog,
}: {
  clientId: string;
  redirectUri: string;
  state: string;
  showDialog?: boolean;
}): string {
  const scope = SPOTIFY_SCOPES.join(" ");
  return (
    "https://accounts.spotify.com/authorize" +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(clientId)}` +
    `&scope=${encodeURIComponent(scope)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&state=${encodeURIComponent(state)}` +
    (showDialog ? `&show_dialog=true` : "")
  );
}

async function waitForSpotifyCallback({
  redirectUri,
  expectedState,
  timeoutMs,
  onListening,
}: {
  redirectUri: string;
  expectedState: string;
  timeoutMs: number;
  onListening?: () => void;
}): Promise<string> {
  const redirect = new URL(redirectUri);
  const port = Number(redirect.port || "80");
  const pathName = redirect.pathname || "/";

  return new Promise((resolve, reject) => {
    let timeoutId: NodeJS.Timeout | null = null;

    const server = http.createServer((req, res) => {
      try {
        const requestUrl = new URL(req.url || "/", redirectUri);
        if (requestUrl.pathname !== pathName) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }

        const error = requestUrl.searchParams.get("error");
        const state = requestUrl.searchParams.get("state");
        const code = requestUrl.searchParams.get("code");

        if (error) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain");
          res.end(`Auth error: ${error}`);
          cleanup();
          reject(new Error(`Spotify auth error: ${error}`));
          return;
        }

        if (!state || state !== expectedState) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain");
          res.end("Invalid state. Please retry.");
          return;
        }

        if (!code) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain");
          res.end("Missing code. Please retry.");
          return;
        }

        res.statusCode = 200;
        res.setHeader("Content-Type", "text/plain");
        res.end("Success. You can close this tab and return to the terminal.");

        cleanup();
        resolve(code);
      } catch (e) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain");
        res.end("Unexpected error");
        cleanup();
        reject(e);
      }
    });

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = null;
      try {
        server.close();
      } catch {
        // ignore
      }
    };

    server.on("error", (err: any) => {
      cleanup();
      if (err && err.code === "EADDRINUSE") {
        reject(
          new Error(
            `Port ${port} is already in use. Stop the other process or change SPOTIFY_REDIRECT_URI (and update it in the Spotify dashboard).`
          )
        );
      } else {
        reject(err);
      }
    });

    server.listen(port, redirect.hostname, () => {
      try {
        onListening?.();
      } catch {
        // ignore
      }
      timeoutId = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for Spotify callback"));
      }, timeoutMs);
    });
  });
}

export async function getSpotifyAccessToken({
  clientId,
  clientSecret,
  redirectUri,
  cachePath,
  forceLogin,
}: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  cachePath: string;
  forceLogin: boolean;
}): Promise<string> {
  if (!forceLogin) {
    const cachedRefreshToken = loadCachedRefreshToken(cachePath);
    if (cachedRefreshToken) {
      try {
        const tokenJson = await spotifyTokenRequest({
          clientId,
          clientSecret,
          bodyParams: {
            grant_type: "refresh_token",
            refresh_token: cachedRefreshToken,
          },
        });

        const accessToken = tokenJson.access_token;
        const refreshToken =
          typeof tokenJson.refresh_token === "string"
            ? tokenJson.refresh_token
            : cachedRefreshToken;

        if (refreshToken) saveCachedRefreshToken(cachePath, refreshToken);
        if (accessToken) return accessToken;
      } catch {
        // fall back to interactive login
      }
    }
  }

  const state = crypto.randomBytes(16).toString("hex");
  const authUrl = buildSpotifyAuthorizeUrl({
    clientId,
    redirectUri,
    state,
    showDialog: Boolean(forceLogin),
  });

  const code = await waitForSpotifyCallback({
    redirectUri,
    expectedState: state,
    timeoutMs: 10 * 60 * 1000,
    onListening: () => {
      console.log("\nAuthorize Spotify in your browser:");
      console.log(authUrl + "\n");
      openInBrowser(authUrl);
    },
  });

  const tokenJson = await spotifyTokenRequest({
    clientId,
    clientSecret,
    bodyParams: {
      grant_type: "authorization_code",
      code: String(code),
      redirect_uri: redirectUri,
    },
  });

  const accessToken = tokenJson.access_token;
  const refreshToken = tokenJson.refresh_token;
  if (typeof refreshToken === "string" && refreshToken) {
    saveCachedRefreshToken(cachePath, refreshToken);
  }
  if (!accessToken)
    throw new Error("Spotify token response missing access_token");
  return accessToken;
}

export function buildSearchQuery(trackString: string): string {
  const normalized = normalizeTrackText(trackString);
  const m = normalized.match(/^(.+?)\s*-\s*(.+)$/);
  if (!m) return normalized;
  const artist = m[1].trim();
  const title = m[2].trim();
  if (!artist || !title) return normalized;
  return `track:${title} artist:${artist}`;
}

type TrackParts = {
  artist: string;
  title: string;
};

type SpotifyTrackItem = {
  uri?: string;
  id?: string;
  name?: string;
  artists?: { name?: string }[];
  popularity?: number;
};

type TrackMatchResult = {
  item: SpotifyTrackItem;
  score: number;
  titleScore: number;
  artistScore: number;
};

const MATCH_MIN_TITLE_SCORE = 0.6;
const MATCH_MIN_ARTIST_SCORE = 0.5;
const MATCH_MIN_COMBINED_SCORE = 0.82;
const MATCH_EARLY_ACCEPT_SCORE = 0.92;

const ARTIST_STOP_WORDS = new Set(["the", "a", "an"]);

function parseTrackString(trackString: string): TrackParts | null {
  const normalized = normalizeTrackText(trackString);
  const m = normalized.match(/^(.+?)\s*-\s*(.+)$/);
  if (!m) return null;
  const artist = m[1].trim();
  const title = m[2].trim();
  if (!artist || !title) return null;
  return { artist, title };
}

function stripParentheticals(text: string): string {
  return String(text || "")
    .replace(/\s*[\(\[].*?[\)\]]\s*/g, " ")
    .trim();
}

function stripFeaturing(text: string): string {
  return String(text || "")
    .replace(/\b(feat|featuring|ft)\b.*$/i, "")
    .trim();
}

function normalizeForCompare(text: string): string {
  return String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function removeStopWords(text: string, stopWords: Set<string>): string {
  if (!text) return "";
  const tokens = text.split(" ").filter((t) => t && !stopWords.has(t));
  return tokens.join(" ");
}

function uniqueStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of items) {
    if (!item) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    unique.push(item);
  }
  return unique;
}

function getTitleVariants(title: string): string[] {
  const variants = [
    normalizeForCompare(title),
    normalizeForCompare(stripParentheticals(title)),
    normalizeForCompare(stripFeaturing(title)),
    normalizeForCompare(stripFeaturing(stripParentheticals(title))),
  ];
  return uniqueStrings(variants).filter(Boolean);
}

function getArtistVariants(artist: string): string[] {
  const base = normalizeForCompare(artist);
  const noFeat = normalizeForCompare(stripFeaturing(artist));
  const variants = [
    base,
    noFeat,
    removeStopWords(base, ARTIST_STOP_WORDS),
    removeStopWords(noFeat, ARTIST_STOP_WORDS),
  ];
  return uniqueStrings(variants).filter(Boolean);
}

function scoreTextMatch(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const tokensA = new Set(a.split(" ").filter(Boolean));
  const tokensB = new Set(b.split(" ").filter(Boolean));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;

  const lengthRatio =
    Math.min(a.length, b.length) / Math.max(a.length, b.length);
  const substringScore = a.includes(b) || b.includes(a) ? lengthRatio : 0;

  return Math.max(jaccard, substringScore);
}

function scoreBestVariantMatch(
  aVariants: string[],
  bVariants: string[]
): number {
  let best = 0;
  for (const a of aVariants) {
    for (const b of bVariants) {
      const score = scoreTextMatch(a, b);
      if (score > best) best = score;
    }
  }
  return best;
}

function scoreTrackMatch(
  requested: TrackParts,
  item: SpotifyTrackItem
): TrackMatchResult {
  const itemTitle = String(item.name || "");
  const itemArtists = (item.artists || [])
    .map((a) => String(a?.name || ""))
    .filter(Boolean);

  const titleScore = scoreBestVariantMatch(
    getTitleVariants(requested.title),
    getTitleVariants(itemTitle)
  );

  const requestedArtistVariants = getArtistVariants(requested.artist);
  let artistScore = 0;
  for (const artist of itemArtists) {
    const score = scoreBestVariantMatch(
      requestedArtistVariants,
      getArtistVariants(artist)
    );
    if (score > artistScore) artistScore = score;
  }

  const score = titleScore * 0.6 + artistScore * 0.4;

  return { item, score, titleScore, artistScore };
}

function isAcceptableMatch(match: TrackMatchResult): boolean {
  return (
    match.score >= MATCH_MIN_COMBINED_SCORE &&
    match.titleScore >= MATCH_MIN_TITLE_SCORE &&
    match.artistScore >= MATCH_MIN_ARTIST_SCORE
  );
}

export function buildSearchQueries(trackString: string): string[] {
  const parsed = parseTrackString(trackString);
  if (!parsed) return [normalizeTrackText(trackString)];
  const title = parsed.title;
  const artist = parsed.artist;
  const queries = [
    `track:${title} artist:${artist}`,
    `track:${title}`,
    `${title} ${artist}`,
  ];
  return uniqueStrings(queries.map((q) => q.trim()).filter(Boolean));
}

export function pickBestSpotifyMatch(
  trackString: string,
  items: SpotifyTrackItem[]
): TrackMatchResult | null {
  const parsed = parseTrackString(trackString);
  if (!parsed) return null;
  let best: TrackMatchResult | null = null;
  for (const item of items) {
    if (!item || !item.uri) continue;
    const result = scoreTrackMatch(parsed, item);
    if (!best || result.score > best.score) {
      best = result;
    } else if (best && result.score === best.score) {
      const popularity = Number(result.item.popularity || 0);
      const bestPopularity = Number(best.item.popularity || 0);
      if (popularity > bestPopularity) best = result;
    }
  }
  if (!best) return null;
  return isAcceptableMatch(best) ? best : null;
}

export async function createSpotifyPlaylist({
  accessToken,
  name,
  description,
  isPublic,
}: {
  accessToken: string;
  name: string;
  description: string;
  isPublic: boolean;
}): Promise<any> {
  const me = await spotifyApiFetch(
    "https://api.spotify.com/v1/me",
    accessToken
  );
  return spotifyApiFetch(
    `https://api.spotify.com/v1/users/${me.id}/playlists`,
    accessToken,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        public: Boolean(isPublic),
        description: description || "",
      }),
    }
  );
}

export async function searchTrackUris({
  accessToken,
  tracks,
}: {
  accessToken: string;
  tracks: string[];
}): Promise<{ uris: string[]; notFound: string[] }> {
  const uris: string[] = [];
  const notFound: string[] = [];

  for (const track of tracks) {
    const queries = buildSearchQueries(track);
    const seenUris = new Set<string>();
    let bestMatch: TrackMatchResult | null = null;

    for (const q of queries) {
      const url =
        "https://api.spotify.com/v1/search" +
        `?type=track&limit=8&q=${encodeURIComponent(q)}`;

      const data = await spotifyApiFetch(url, accessToken);
      const items: SpotifyTrackItem[] =
        (data && data.tracks && data.tracks.items) || [];
      const uniqueItems = items.filter((item) => {
        const uri = item && item.uri ? String(item.uri) : "";
        if (!uri || seenUris.has(uri)) return false;
        seenUris.add(uri);
        return true;
      });

      const match = pickBestSpotifyMatch(track, uniqueItems);
      if (match && (!bestMatch || match.score > bestMatch.score)) {
        bestMatch = match;
      }

      if (bestMatch && bestMatch.score >= MATCH_EARLY_ACCEPT_SCORE) {
        break;
      }
    }

    if (bestMatch && bestMatch.item.uri) uris.push(bestMatch.item.uri);
    else notFound.push(track);

    await sleep(120);
  }

  return { uris, notFound };
}

export async function addTracksToPlaylist({
  accessToken,
  playlistId,
  uris,
}: {
  accessToken: string;
  playlistId: string;
  uris: string[];
}): Promise<void> {
  for (let i = 0; i < uris.length; i += 100) {
    const batch = uris.slice(i, i + 100);
    await spotifyApiFetch(
      `https://api.spotify.com/v1/playlists/${playlistId}/tracks`,
      accessToken,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uris: batch }),
      }
    );
  }
}
