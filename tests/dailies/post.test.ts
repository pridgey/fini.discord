import { describe, expect, it } from "bun:test";
import type {
  DailyGuessRecord,
  DailyRoundRecord,
} from "../../modules/dailies/geo/dailyStore";
import sharp from "sharp";
import {
  RECAP_IMAGE,
  dailyPost,
  finishBrief,
  finishCardText,
  finishText,
  todaysFinishes,
  latestSection,
  latestWins,
  recapImage,
  recapLayout,
  recapLines,
  todayLines,
} from "../../modules/dailies/post";
import { generatePuzzle } from "../../modules/dailies/weave/puzzle";
import type {
  ReelPlayRecord,
  ReelRoundRecord,
} from "../../modules/dailies/reel/store";
import type {
  WeavePlayRecord,
  WeaveRoundRecord,
} from "../../modules/dailies/weave/store";
import type {
  GistPlayRecord,
  GistRoundRecord,
} from "../../modules/dailies/gist/store";
import { currentPrices } from "../../modules/dailies/gist/game";

const gistRound: GistRoundRecord = {
  id: "gistround123456",
  day: "2026-10-18",
  category: "Saying",
  text: "BETTER LATE THAN NEVER",
  prices: currentPrices(),
  difficulty: 34,
  posts: {},
};

/** A go at Gist that kept `pot` fc, after `letters` letters, solved or not. */
const gistPlay = (
  username: string,
  letters: number,
  pot: number,
  solved: boolean,
): GistPlayRecord => ({
  id: `gist-${username}`,
  round: gistRound.id,
  server_id: "server",
  user_id: username,
  username,
  moves: [
    ...Array.from({ length: letters }, (_, i) => ({
      kind: "letter" as const,
      letter: "BCDFG"[i],
      price: 1,
      hits: 0,
      pot,
    })),
    ...(solved
      ? [
          {
            kind: "solve" as const,
            guess: gistRound.text,
            result: "correct" as const,
            cost: 0,
            pot,
          },
        ]
      : []),
  ],
  pot,
  paid: solved ? pot : 0,
  solved,
  finished: solved,
});

const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

const reelRound: ReelRoundRecord = {
  id: "reelround123456",
  day: "2026-10-18",
  movie_id: 157336,
  title: "Interstellar",
  year: "2014",
  frames: ["/1.jpg", "/2.jpg", "/3.jpg", "/4.jpg", "/5.jpg"],
  posts: {},
};

/** A go at Reel: `misses` wrong turns, then the answer if `solved`. */
const reelPlay = (
  username: string,
  misses: number,
  solved: boolean,
): ReelPlayRecord => ({
  id: `reel-${username}`,
  round: reelRound.id,
  server_id: "server",
  user_id: username,
  username,
  guesses: [
    ...Array.from({ length: misses }, () => ({ kind: "skip" as const })),
    ...(solved
      ? [
          {
            kind: "guess" as const,
            movieId: 157336,
            title: "Interstellar",
            year: "2014",
          },
        ]
      : []),
  ],
  paid: 0,
  solved,
  finished: solved || misses >= 5,
});

const geoRound = {
  id: "georound1234567",
  day: "2026-10-18",
  place: { city: "Lyon", province: "Auvergne-Rhône-Alpes", country: "France" },
  photos: ["a.jpg", "b.jpg", "c.jpg"],
  posts: {},
} as unknown as DailyRoundRecord;

/** A guess that climbed the ladder as far as `rung`. */
const guess = (
  username: string,
  total: number,
  { km = 10, rung = "city" }: { km?: number; rung?: string } = {},
) => {
  const ladder = ["continent", "country", "province", "city"];
  const checks = ladder
    .slice(0, ladder.indexOf(rung) + 1)
    .map((kind) => ({ kind, label: kind, outcome: "earned", fc: 1 }));
  return { user_id: username, username, total, km, checks } as DailyGuessRecord;
};

const puzzle = generatePuzzle(seeded(7));
const weaveRound: WeaveRoundRecord = {
  ...puzzle,
  id: "weaveround12345",
  day: "2026-10-18",
  posts: {},
};

const board = (
  username: string,
  found: number[],
  guesses: number,
  finished = false,
): WeavePlayRecord => ({
  id: `play-${username}`,
  round: weaveRound.id,
  server_id: "s",
  user_id: username,
  username,
  found,
  hinted: [],
  thread_guess: "",
  thread_fc: 0,
  guesses,
  paid: found.length * 5,
  finished,
});
const ALL_WORDS = [0, 1, 2, 3, 4];

type Post = ReturnType<typeof dailyPost>;
/** Every text in a post's cards, joined. */
const textOf = (post: Post) =>
  post.components
    .flatMap((card) => card.toJSON().components)
    .map((part) => ("content" in part ? part.content : ""))
    .join("\n");
/** The custom ids of a post's buttons. */
const buttonIds = (post: Post) =>
  JSON.stringify(post.components.map((card) => card.toJSON())).match(
    /(geodaily|weave|reel):[^"]+/g,
  ) ?? [];

describe("the daily post", () => {
  it("recaps yesterday: each answer and the top three", () => {
    const lines = recapLines({
      geo: {
        round: geoRound,
        guesses: [
          guess("Aya", 214),
          guess("Fen", 90),
          guess("Bo", 40),
          guess("Cy", 5),
        ],
      },
      weave: {
        round: weaveRound,
        plays: [
          board("Aya", ALL_WORDS, 9, true),
          board("Fen", [0], 3),
          board("Idle", [], 0),
        ],
      },
    }).join("\n");

    expect(lines).toContain(
      "Where in the world was **Lyon, Auvergne-Rhône-Alpes, France**",
    );
    expect(lines).toContain(
      "🥇 **Aya** 214 fc · 🥈 **Fen** 90 fc · 🥉 **Bo** 40 fc",
    );
    expect(lines).not.toContain("Cy");
    expect(lines).toContain(`thread was **${puzzle.thread.toUpperCase()}**`);
    expect(lines).toContain("🥇 **Aya** 25 fc · 🥈 **Fen** 5 fc");
    // An opened board with nothing played doesn't count.
    expect(lines).not.toContain("Idle");
  });

  it("leaves out a game that wasn't posted yesterday, and the recap when none was", () => {
    expect(recapLines({ geo: null, weave: null })).toEqual([]);
    const geoOnly = recapLines({
      geo: { round: geoRound, guesses: [] },
      weave: null,
    });
    expect(geoOnly.join("\n")).toContain("Nobody played it.");
    expect(geoOnly.join("\n")).not.toContain("Weave");
  });

  it("shows each game's live line: who's played, and who solved Weave, fewest guesses first", () => {
    const text = todayLines({
      geo: { round: geoRound, guesses: [guess("Aya", 214), guess("Fen", 90)] },
      weave: {
        round: weaveRound,
        plays: [
          board("Fen", ALL_WORDS, 12, true),
          board("Aya", ALL_WORDS, 7, true),
          board("Bo", [0, 1], 4),
        ],
      },
    }).join("\n");

    expect(text).toContain(
      "Played by 2 · 🏙️ **Aya**, **Fen** found the city · closest 10 km",
    );
    expect(text).toContain(
      "Solved by **Aya** (7 guesses), **Fen** (12) · 3 playing",
    );
  });

  it("names the best rung reached when nobody has found the city", () => {
    const live = (guesses: DailyGuessRecord[]) =>
      todayLines({ geo: { round: geoRound, guesses }, weave: null }).join("\n");

    expect(
      live([
        guess("Aya", 60, { km: 134, rung: "country" }),
        guess("Fen", 40, { km: 862, rung: "continent" }),
      ]),
    ).toContain("Played by 2 · best so far: the country · closest 134 km");
    expect(live([guess("Bo", 10, { km: 13935, rung: "none" })])).toContain(
      "Played by 1 · nobody's found the continent yet · closest 13,935 km",
    );
  });

  it("names three city finders and counts the rest", () => {
    const finders = ["Aya", "Fen", "Bo", "Cy", "Di"].map((name) =>
      guess(name, 150, { km: 3 }),
    );
    expect(
      todayLines({
        geo: { round: geoRound, guesses: finders },
        weave: null,
      }).join("\n"),
    ).toContain(
      "Played by 5 · 🏙️ **Aya**, **Fen**, **Bo** +2 more found the city · closest 3 km",
    );
  });

  it("says when nobody has played or solved yet", () => {
    const text = todayLines({
      geo: { round: geoRound, guesses: [] },
      weave: { round: weaveRound, plays: [] },
    }).join("\n");

    expect(text).toContain("No guesses yet.");
    expect(text).toContain("Nobody's solved it yet.");
  });

  it("has a button for each of today's games, and none for a game that isn't up", () => {
    const both = dailyPost(
      { geo: null, weave: null },
      {
        geo: { round: geoRound, guesses: [] },
        weave: { round: weaveRound, plays: [] },
      },
    );
    expect(buttonIds(both)).toEqual([
      `geodaily:play:${geoRound.id}`,
      `weave:${weaveRound.id}:open`,
    ]);

    // Weave on trial: only the location game is in the post.
    const geoOnly = dailyPost(
      { geo: null, weave: null },
      { geo: { round: geoRound, guesses: [] }, weave: null },
    );
    expect(textOf(geoOnly)).not.toContain("Weave");
    expect(buttonIds(geoOnly)).toHaveLength(1);
  });

  it("shows Reel with its live line and button, fewest frames first", () => {
    const post = dailyPost(
      { geo: null, weave: null },
      {
        geo: null,
        weave: null,
        reel: {
          round: reelRound,
          plays: [
            reelPlay("Fen", 3, true),
            reelPlay("Aya", 1, true),
            reelPlay("Bo", 2, false),
            reelPlay("Idle", 0, false),
          ],
        },
      },
    );
    const text = textOf(post);
    expect(text).toContain("🎬 **Reel** · up to 30 fc");
    expect(text).toContain(
      "Solved by **Aya** (frame 2), **Fen** (4) · 3 playing",
    );
    expect(text).not.toContain("Interstellar");
    expect(buttonIds(post)).toEqual([`reel:${reelRound.id}:open`]);
  });

  it("names yesterday's film with who got it", () => {
    const lines = recapLines({
      geo: null,
      weave: null,
      reel: {
        round: reelRound,
        plays: [
          reelPlay("Fen", 3, true),
          reelPlay("Aya", 0, true),
          reelPlay("Bo", 5, false),
        ],
      },
    }).join("\n");
    expect(lines).toContain("🎬 Reel's film was **Interstellar (2014)**.");
    expect(lines).toContain("🥇 **Aya** 30 fc · 🥈 **Fen** 10 fc");
    expect(lines).not.toContain("Bo");

    const missed = recapLines({
      geo: null,
      weave: null,
      reel: { round: reelRound, plays: [reelPlay("Bo", 5, false)] },
    }).join("\n");
    expect(missed).toContain("Nobody got it.");
  });

  it("puts Yesterday and Today in cards of their own, a blank line between games", () => {
    const games = {
      geo: { round: geoRound, guesses: [guess("Aya", 214)] },
      weave: { round: weaveRound, plays: [] },
    };
    const post = dailyPost(games, games, { withImage: true });
    const [yesterday, today] = post.components.map((card) => card.toJSON());

    expect(post.components).toHaveLength(2);
    expect(JSON.stringify(yesterday)).toContain("Yesterday");
    expect(JSON.stringify(yesterday)).toContain(`attachment://${RECAP_IMAGE}`);
    expect(JSON.stringify(today)).toContain("Today's dailies");
    expect(textOf(post)).toContain("fc\n\n🧵");
  });

  it("leaves out the Yesterday card when nothing was posted yesterday, and the image when there isn't one", () => {
    const today = { geo: { round: geoRound, guesses: [] }, weave: null };
    expect(
      dailyPost({ geo: null, weave: null }, today).components,
    ).toHaveLength(1);

    const noImage = dailyPost(
      { geo: { round: geoRound, guesses: [] }, weave: null },
      today,
    );
    expect(JSON.stringify(noImage.components[0].toJSON())).not.toContain(
      "attachment://",
    );
  });
});

describe("yesterday's image", () => {
  it("fits each game in a cell, two by two", async () => {
    const one = await recapImage({
      geo: null,
      weave: { round: weaveRound, plays: [] },
    });
    expect(await sharp(one!).metadata()).toMatchObject({
      width: 640,
      height: 360,
    });
    const two = await recapImage({
      geo: null,
      weave: { round: weaveRound, plays: [] },
      gist: { round: gistRound, plays: [] },
    });
    expect(await sharp(two!).metadata()).toMatchObject({
      width: 640 * 2 + 24,
      height: 360,
    });
    expect(await recapImage({ geo: null, weave: null })).toBeNull();
  });

  it("goes two by two from three games, a lone last one centred", () => {
    const size = { width: 640, height: 360 };
    const three = recapLayout([size, size, size]);
    expect(three).toMatchObject({ width: 1304, height: 744 });
    expect(three.cells).toEqual([
      { left: 0, top: 0 },
      { left: 664, top: 0 },
      { left: 332, top: 384 },
    ]);
    expect(recapLayout([size, size, size, size]).cells[3]).toEqual({
      left: 664,
      top: 384,
    });
    // A picture smaller than its cell is centred in it.
    expect(recapLayout([{ width: 360, height: 360 }]).cells[0]).toEqual({
      left: 140,
      top: 0,
    });
  });
});

describe("Gist in the post", () => {
  const plays = [
    gistPlay("Fen", 4, 40, true),
    gistPlay("Aya", 2, 61, true),
    gistPlay("Bo", 3, 50, false),
  ];

  it("recaps the phrase and the best pots kept", () => {
    expect(
      recapLines({ geo: null, weave: null, gist: { round: gistRound, plays } }),
    ).toEqual([
      "💡 Gist was **BETTER LATE THAN NEVER**.\n-# 🥇 **Aya** 61 fc · 🥈 **Fen** 40 fc",
    ]);
    expect(
      recapLines({
        geo: null,
        weave: null,
        gist: { round: gistRound, plays: [gistPlay("Bo", 3, 50, false)] },
      })[0],
    ).toContain("Nobody got it.");
  });

  it("ranks today's solvers by what they kept", () => {
    expect(
      todayLines({ geo: null, weave: null, gist: { round: gistRound, plays } }),
    ).toEqual([
      "💡 **Gist** · up to 75 fc\n-# Solved by **Aya** (61 fc), **Fen** (40) · 3 playing",
    ]);
  });

  it("has a button that opens it", () => {
    const post = dailyPost(
      { geo: null, weave: null },
      { geo: null, weave: null, gist: { round: gistRound, plays: [] } },
    );
    expect(JSON.stringify(post.components.at(-1)!.toJSON())).toContain(
      "gist:gistround123456:open",
    );
  });
});

describe("finishing a game", () => {
  it("tells the channel what the player won", () => {
    expect(
      finishText({ game: "geo", userId: "u1", name: "graham1", total: 267, cityRight: true }),
    ).toBe(
      "🌍 **graham1** played today's **Where in the World** and won **267 fc**, right down to the city!",
    );
    expect(
      finishText({ game: "geo", userId: "u1", name: "Bo", total: 0, cityRight: false }),
    ).toBe(
      "🌍 **Bo** played today's **Where in the World** and came away empty-handed.",
    );
    expect(
      finishText({
        game: "weave",
        userId: "u1",
        name: "Aya",
        guesses: 7,
        fc: 58,
        thread: true,
      }),
    ).toBe(
      "🧵 **Aya** solved today's **Weave**, thread and all, in 7 guesses and won **58 fc**!",
    );
    expect(finishText({ game: "reel", userId: "u1", name: "Fen", frame: 2, fc: 25 })).toBe(
      "🎬 **Fen** named today's **Reel** on frame 2 and won **25 fc**!",
    );
    expect(finishText({ game: "gist", userId: "u1", name: "Bo", fc: 48, letters: 1 })).toBe(
      "💡 **Bo** got the gist of today's **Gist** after 1 letter and kept **48 fc**!",
    );
  });

  it("says an earlier game in brief", () => {
    expect(
      finishBrief({ game: "geo", userId: "u1", name: "Bo", total: 214, cityRight: true }),
    ).toBe("🌍 Where in the World · 214 fc, to the city");
    expect(
      finishBrief({ game: "geo", userId: "u1", name: "Bo", total: 0, cityRight: false }),
    ).toBe("🌍 Where in the World · empty-handed");
    expect(
      finishBrief({ game: "weave", userId: "u1", name: "Bo", guesses: 1, fc: 60, thread: true }),
    ).toBe("🧵 Weave + thread · 1 guess · 60 fc");
    expect(
      finishBrief({ game: "reel", userId: "u1", name: "Bo", frame: 3, fc: 20 }),
    ).toBe("🎬 Reel · frame 3 · 20 fc");
    expect(
      finishBrief({ game: "gist", userId: "u1", name: "Bo", fc: 40, letters: 5 }),
    ).toBe("💡 Gist · 5 letters · 40 fc");
  });

  it("puts the newest game in full on the card, the earlier ones under it newest first", () => {
    const text = finishCardText(
      { game: "gist", userId: "u1", name: "Bo", fc: 48, letters: 1 },
      [
        { game: "geo", userId: "u1", name: "Bo", total: 214, cityRight: false },
        { game: "reel", userId: "u1", name: "Bo", frame: 2, fc: 25 },
      ],
    );
    expect(text.split("\n")).toEqual([
      "💡 **Bo** got the gist of today's **Gist** after 1 letter and kept **48 fc**!",
      "-# 🎬 Reel · frame 2 · 25 fc",
      "-# 🌍 Where in the World · 214 fc",
    ]);
  });
});

describe("the Latest section", () => {
  /** A record saved at `minute` past noon, as Pocketbase stamps it. */
  const at = <T extends object>(record: T, minute: number): T => ({
    ...record,
    updated: `2026-10-18 12:${String(minute).padStart(2, "0")}:00.000Z`,
  });

  it("names the two newest wins across every game, newest first", () => {
    const today = {
      geo: {
        round: geoRound,
        guesses: [at(guess("Aya", 214), 5), at(guess("Nil", 0), 50)],
      },
      weave: {
        round: weaveRound,
        plays: [
          at(board("Fen", ALL_WORDS, 9, true), 20),
          at(board("Half", [0, 1], 4), 55),
        ],
      },
      gist: {
        round: gistRound,
        plays: [at(gistPlay("Bo", 2, 40, true), 30), at(gistPlay("Cy", 3, 0, false), 59)],
      },
    } as unknown as Parameters<typeof latestWins>[0];

    // Bo's Gist at :30, then Fen's Weave at :20; Aya's :05 is a third. Nil
    // came away empty, Half and Cy haven't finished: none of them is a win.
    expect(latestWins(today).map(({ finish }) => finish.name)).toEqual([
      "Bo",
      "Fen",
    ]);
    const section = latestSection(today)!;
    expect(section).toContain("### 🏁 Latest");
    expect(section).toContain("**Bo** got the gist of today's **Gist**");
    expect(section).toContain("**Fen** solved today's **Weave**");
    expect(section).not.toContain("Aya");
    // When, as a timestamp Discord keeps relative.
    expect(section).toMatch(/<t:\d+:R>/);
  });

  it("keeps every finish for the players' cards, empty-handed guesses too, oldest first", () => {
    const today = {
      geo: {
        round: geoRound,
        guesses: [at(guess("Aya", 214), 5), at(guess("Nil", 0), 50)],
      },
      weave: {
        round: weaveRound,
        plays: [at(board("Aya", ALL_WORDS, 9, true), 20), at(board("Half", [0, 1], 4), 55)],
      },
    } as unknown as Parameters<typeof todaysFinishes>[0];
    expect(
      todaysFinishes(today).map(({ finish }) => `${finish.userId} ${finish.game}`),
    ).toEqual(["Aya geo", "Aya weave", "Nil geo"]);
  });

  it("is left out until someone wins", () => {
    const today = { geo: { round: geoRound, guesses: [guess("Nil", 0)] }, weave: null };
    expect(latestSection(today)).toBeNull();
    expect(JSON.stringify(dailyPost({ geo: null, weave: null }, today).components.map((c) => c.toJSON()))).not.toContain("Latest");
  });

  it("goes in the Today card, under the games", () => {
    const today = {
      geo: { round: geoRound, guesses: [at(guess("Aya", 214), 5)] },
      weave: null,
    };
    const text = JSON.stringify(
      dailyPost({ geo: null, weave: null }, today).components.map((c) => c.toJSON()),
    );
    expect(text).toContain("Today's dailies");
    expect(text.indexOf("Where in the world")).toBeLessThan(text.indexOf("Latest"));
    expect(text).toContain("**Aya** played today's **Where in the World** and won **214 fc**");
  });
});
