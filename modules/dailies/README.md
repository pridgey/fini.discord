# Dailies

Games with one round a day for everyone, which go up at noon Mountain time
(`POST_HOUR` in `shared.ts`). A round stays open until the next one goes up.

## The daily post (`post.ts`)

One message a day in each server's bot channel (`/config bot_channel`),
however many games there are and however many people play. Servers without a
bot channel are skipped. It's two cards:

- **Yesterday:** each game's answer and its top three, with an empty line
  between games, over **one image** of every game's solved state - the map
  of everyone's guesses, the solved Weave grid, Reel's last frame, Gist's
  phrase - each fitted inside an equal cell, two side by side and from three
  games two by two, a lone last one centred (`recapImage`, `recapLayout`), so
  the post grows by a row at most as games are added.
- **Today:** each game, what it pays, and a live line - "Played by 4 · 🏙️
  **Aya** found the city · closest 2 km", "Solved by **Aya** (7 guesses),
  **Fen** (12) · 6 playing", "Solved by **Aya** (frame 2) · 5 playing",
  "Solved by **Aya** (61 fc), **Fen** (44) · 3 playing" - which the bot keeps
  current by editing the post a few seconds after someone plays (plays close
  together share one edit). Under the games, a **🏁 Latest** section names
  the day's two newest wins across every game, each with a relative time
  (`latestWins`): a Where in the World that paid, or a Weave, Reel or Gist
  solved. It's rebuilt from the plays and their `updated` time, so it
  survives a restart. A button for each game opens it privately.

The post is rebuilt from what's stored each time; an edit sends only the cards,
so the image it was posted with stays. It's recorded on every game's round as
the server's post, marked `combined`; the live line only ever edits a post
marked that way, never a game's own post from before. A new daily adds a
recap paragraph, a picture in the recap image, a today paragraph and a button.

A game ready after the day's post is out - its first day, or a round that
couldn't be had at noon - is posted on its own (`ownPost`) and joins the
combined post from the next day. Reel and Gist both can be.

**Finishing a game** - locking in a location guess, finding Weave's last
word, naming Reel's film, or solving Gist - is also announced in a small card in the same channel, with a button
linking back to the day's post (`announceFinish`). Each player has one card a
day: the game they just finished told in full, and their earlier games that day
in brief under it (`🎬 Reel · frame 2 · 25 fc`), newest first, so it stays
small however many they play. A new finish posts the card again at the bottom
of the channel and deletes their old one - one card per player, not a pile.
The earlier games are rebuilt from the plays, but the cards are tracked in
memory, so after a restart the card already out stays and the next finish
posts a fresh one beside it. A new day starts new cards; yesterday's stay. The game handlers report plays through
`dailyPlayed`, which updates the live line and announces.

`/daily <game>` opens a game for anyone who'd rather type, and `/daily
repost` (the bot admin, or a server admin) sends today's post again at the bottom of the bot
channel, for when it's scrolled out of sight. The new one takes over as the
post the live line edits; the old one stays as it last read.

Rounds and plays live in Pocketbase; their migrations are in `pb_migrations/`.

## Where in the world (`geo/`)

Street photos from Mapillary (Panoramax without `MAPILLARY_TOKEN`). A
Mapillary round shows the town, not one street: the answer's photo and two
more from anywhere inside the same town's boundary, at least 500 m apart
and each with a sign or two of its own (`spreadAcross` in `imagery.ts`). A
town with none to give falls back to the answer's nearest neighbours. Players
type a place or coordinates, check it on a map, and lock in one guess. Paid on
a ladder of checks - hemispheres, continent, country, province, town - up to
150 fc, more for rounds with fewer photos. `judge.ts` has the
rules; `geo/daily.ts` the posting and paying.

## Weave (`weave/`)

A word puzzle in the spirit of LinkedIn's Wend, with a twist of its own: the thread.

Live since 2026-10-16. `WEAVE_LIVE` in `weave/daily.ts` puts it back on
trial: left out of the daily post, only the bot admin can play it (`/daily weave` makes the
day's puzzle on demand), and boards pay nothing.

- **The grid.** 5x5 letters hold five hidden words of 4 to 6 letters that use
  every letter exactly once, each running up, down, left or right
  (`puzzle.ts`: one path through all 25 squares, cut into five pieces, a word
  fitted to each).
- **The thread.** The words' first letters spell a sixth, five-letter word -
  in some order: the generator hands the thread's letters to the words at
  random, so the grid gives no hint of the order, and the thread is an anagram.
  The board shows which of its letters are showing, alphabetically, never where
  they go. A letter shows when its word is found or hinted. A right guess pays
  50 fc with no letters showing, then 25, 20, 15 and 10 with one to four - so
  hinting toward the thread costs as much as finding words does. It can be
  guessed again after a miss, but each wrong guess halves that, rounded down
  (50, 25, 12, 6, 3, 1), and once it's nothing the thread has closed. A guess
  that can't be it - the wrong length, or missing a letter already showing -
  and one already made are free. With all five letters showing it can't be
  guessed. Until 2026-11-18 it was one guess only; a board from then reads its
  one guess as its first miss.
- **Playing.** `/daily weave` (or the post's "My board" button) shows a
  player's board, privately: the grid as an image (`render.ts`) with found
  words coloured along their paths and a hinted first letter ringed, the words
  as blanks with their lengths (shortest first, not in grid order), and the
  thread's letters so far. Buttons open a box to guess words - one or several
  at once - or the thread, and take a hint. A word counts if it's one of the
  five, wherever it's spelled. Boards save as they go.
- **Pay.** 5 fc a word (3 if its hint was taken), paid as each is found, and
  up to 50 for the thread: up to 75 fc. The board says what's still possible,
  which hints and showing letters bring down. Solving every word puts the
  player in the daily post's live line, with how many words they guessed,
  right or wrong.
- **Words.** `words.ts` is everyday English: the 10,000 most common US words
  without swears, kept if the system dictionary has them and doesn't list them
  capitalised (dropping most names), less a short blocklist.

## Reel (`reel/`)

Name the film from its frames. Live since 2026-10-19. That day's post had
already gone up, so Reel was posted on its own; a game that's ready after the
day's post is out always is (`reelOwnPost`), and joins the post from the next
day. `REEL_LIVE` in `reel/daily.ts` puts it back on trial: left out of the
post, only the bot admin can play it (`/daily reel` chooses the day's film on
demand), and nothing is paid.

- **Films.** From TMDB (`reel/tmdb.ts`, `TMDB_TOKEN` in `.env`): a random one
  of the 1,000 most-voted films of all time (`POOL_PAGES`) that hasn't been
  shown before - about 2.7 years of films. Once the pool is used up, the film
  shown longest ago comes back. TMDB asks to be credited, and every board says
  so.
- **Frames.** Five of the film's text-free backdrops, at least 1280 wide,
  spread across its 20 most-voted and shown least-voted first, so a round opens
  on a quieter shot and ends on the famous one. Promo art - posters, key art,
  photoshoots - is left out first: Claude Haiku looks at each candidate
  (`reel/promo.ts`, `ANTHROPIC_API_KEY`), about 20 small images when a round
  is made. A still that's the same shot
  as one already kept - recropped, zoomed, regraded, or a moment apart in one
  photoshoot - is passed over (`reel/shots.ts` slides one over the other and
  compares where they overlap). Two angles on one moment still get through.
- **Playing.** `/daily reel` (or the post's Reel button) shows a player the
  frames so far, newest largest, privately. A guess is typed and matched on
  TMDB's search, by film id, so typos in spacing and capitals, "The" and
  alternate titles all work; a year can be added for remakes ("Dune 1984").
  Any of the answer's own names on TMDB counts first - "Seven" for Se7en,
  which search alone would read as Scream 7. Otherwise a guess counts straight
  away only when exactly one well-known film has the title typed; anything
  less clear - "Jurassic", or "Dune", which two films share - offers up to
  four films as buttons, nearest title first, and nothing counts until one is
  picked. The choices never favour the answer, so being asked gives nothing
  away.
  A guess that finds nothing, or only films with under 100 votes, doesn't
  count; guessing the same film twice doesn't either. Each wrong guess or skip
  shows the next frame.
- **Pay.** 30, 25, 20, 10 or 5 fc for naming it on frames 1 to 5; nothing after
  five misses. The live line ranks solvers by the frame they got it on.

## Gist (`gist/`)

Fill in a hidden phrase by buying letters. Live since 2026-11-18. That day's
post had already gone up, so Gist was posted on its own (`ownPost`), and joins
the post from the next day. `GIST_LIVE` in `gist/daily.ts` puts it back on
trial: left out of the post, only the bot admin can play it (`/daily gist`
chooses the day's phrase on demand), and nothing is paid.

- **The pot.** A board starts with 75 fc. Every letter costs fc from it, and
  a solve keeps what's left, so the decision each turn is whether you've got
  the gist yet. A wrong solve costs 15; a solve that can't fit the board -
  wrong word lengths, a shown letter out of place, a called letter in a
  blank - is refused for free. A board ends when it's solved, given up, or
  the pot is empty; a pot with anything in it can still try a solve.
- **Prices.** Set by how common a letter is in English (`currentPrices` in
  `gist/game.ts`): E 10, T and A 7, down to 1 for B, V, K, J, X, Q and Z. A
  round stores the prices it was played at, so changing them doesn't rewrite
  history. No luck: everyone has the same phrase, prices and pot.
- **Phrases.** `gist/phrases.ts`, about a thousand written for Gist across
  eight categories (Saying, Food & Drink, Place, Thing, Activity, Event,
  Person, Nature). Letters and spaces only; at least 12 letters, or 10 across
  three or more words, so one can't be read off its blanks and category for
  the full pot. The day's is one not used before and inside the difficulty
  band (`DIFFICULTY_BAND`): what a player calling letters most-common-first
  and solving at half shown would keep, 15 to 55 fc. Once all are used, the
  one used longest ago comes back. The file is every answer - players
  shouldn't read it.
- **Playing.** `/daily gist` (or the post's Gist button) shows a player's
  board, privately: the tiles as an image (`gist/render.ts`) - blank slate
  for hidden letters, cream for shown, gold for the one just called, green
  when solved and the missed letters in red when not - the pot, hits and
  misses on lines of their own, and two dropdowns, "Call a consonant" and
  "Buy a vowel", each letter with its price, leaving out ones called or
  unaffordable. Dropdowns are routed like buttons, from
  `selects/individualSelects/`.
- **Pay.** What's left in the pot, on a solve: up to 75 fc. The live line
  ranks solvers by what they kept, fewest letters breaking a tie.
- **The log.** A play's `moves` record every letter with its price, hits and
  the pot after, and every solve with what was typed and whether it was
  right, wrong or didn't fit; each round records its prices and difficulty.
  That's the data for tuning prices and the band later.

