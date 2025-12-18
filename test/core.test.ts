import { describe, expect, it } from "vitest";
import {
  buildSearchQuery,
  normalizeTrackText,
  parseOpenAIPlaylist,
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
          tracks: ["Daft Punk – One More Time", "Invalid Track", "Daft Punk - One More Time"],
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

describe("buildSearchQuery", () => {
  it("builds an artist+title query when possible", () => {
    expect(buildSearchQuery("Daft Punk - One More Time")).toBe(
      "track:One More Time artist:Daft Punk"
    );
  });
});

