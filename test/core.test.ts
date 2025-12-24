import { describe, expect, it } from "vitest";
import {
  buildSearchQuery,
  buildSearchQueries,
  normalizeTrackText,
  pickBestSpotifyMatch,
  parseOpenAIPlaylist,
  parseOpenAITracks,
  parseRemovalSelection,
} from "../src/core.js";

describe("normalizeTrackText", () => {
  it("normalizes whitespace and dash characters", () => {
    expect(normalizeTrackText("  Artist –  Title  ")).toBe("Artist - Title");
  });
});

describe("parseRemovalSelection", () => {
  it("parses single numbers and ranges", () => {
    expect(parseRemovalSelection("2, 5-7", 10)).toEqual([2, 5, 6, 7]);
  });

  it("handles reversed ranges and out-of-bounds values", () => {
    expect(parseRemovalSelection("3-1, 0, 99", 4)).toEqual([1, 2, 3]);
  });
});

describe("parseOpenAIPlaylist", () => {
  it("parses JSON (including code fences) and filters invalid tracks", () => {
    const content = [
      "```json",
      JSON.stringify(
        {
          name: "Test Playlist",
          description: "A test",
          tracks: [
            "Daft Punk – One More Time",
            "Invalid Track",
            "Daft Punk - One More Time",
          ],
        },
        null,
        2
      ),
      "```",
    ].join("\n");

    expect(parseOpenAIPlaylist(content)).toEqual({
      name: "Test Playlist",
      description: "A test",
      tracks: ["Daft Punk - One More Time"],
    });
  });
});

describe("parseOpenAITracks", () => {
  it("parses tracks from a JSON object", () => {
    const content = JSON.stringify(
      {
        tracks: ["Daft Punk - One More Time", "Invalid Track"],
      },
      null,
      2
    );

    expect(parseOpenAITracks(content)).toEqual(["Daft Punk - One More Time"]);
  });

  it("parses tracks from a JSON array", () => {
    const content = JSON.stringify(
      ["Daft Punk - One More Time", "Invalid Track"],
      null,
      2
    );

    expect(parseOpenAITracks(content)).toEqual(["Daft Punk - One More Time"]);
  });
});

describe("buildSearchQuery", () => {
  it("builds an artist+title query when possible", () => {
    expect(buildSearchQuery("Daft Punk - One More Time")).toBe(
      "track:One More Time artist:Daft Punk"
    );
  });
});

describe("buildSearchQueries", () => {
  it("returns multiple query strategies", () => {
    expect(buildSearchQueries("Daft Punk - One More Time")).toEqual([
      "track:One More Time artist:Daft Punk",
      "track:One More Time",
      "One More Time Daft Punk",
    ]);
  });
});

describe("pickBestSpotifyMatch", () => {
  it("prefers the correct artist when titles match", () => {
    const items = [
      {
        uri: "spotify:track:1",
        name: "Hey Jude",
        artists: [{ name: "Wilson Pickett" }],
        popularity: 40,
      },
      {
        uri: "spotify:track:2",
        name: "Hey Jude - Remastered 2015",
        artists: [{ name: "The Beatles" }],
        popularity: 80,
      },
    ];

    const match = pickBestSpotifyMatch("The Beatles - Hey Jude", items);
    expect(match?.item?.uri).toBe("spotify:track:2");
  });

  it("returns null when the best match is too weak", () => {
    const items = [
      {
        uri: "spotify:track:1",
        name: "Great Gig in the Sky",
        artists: [{ name: "Pink Floyd" }],
        popularity: 90,
      },
    ];

    const match = pickBestSpotifyMatch(
      "Gregorian - The Great Gig in the Sky",
      items
    );
    expect(match).toBeNull();
  });
});
