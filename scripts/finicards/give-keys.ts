import { grantItems, V2_ITEM } from "../../modules/finicards/itemStore";
import { pb } from "../../utilities/pocketbase";
import type { V2ItemRecord } from "../../types/PocketbaseTablesV2";

/**
 * Gives every member of every server Fini is in a Dungeon Key: one free run.
 *
 *   bun --env-file=.env run scripts/finicards/give-keys.ts christmas-2026             dry run
 *   bun --env-file=.env run scripts/finicards/give-keys.ts christmas-2026 --commit
 *
 * The name is the giveaway's, kept on each key as its source. Nobody gets two
 * from one giveaway, so running it again only reaches whoever was missed.
 */

const args = process.argv.slice(2);
const commit = args.includes("--commit");
const giveaway = args.find((arg) => !arg.startsWith("--"));
if (!giveaway) {
  console.log("Name the giveaway, e.g. give-keys.ts christmas-2026 [--commit]");
  process.exit(1);
}

const discord = async <T>(path: string): Promise<T> => {
  const response = await fetch(`https://discord.com/api/v10${path}`, {
    headers: { Authorization: `Bot ${process.env.FINI_TOKEN}` },
  });
  if (!response.ok)
    throw new Error(`Discord said ${response.status} to ${path}`);
  return (await response.json()) as T;
};

type Member = { user: { id: string; bot?: boolean } };

const membersOf = async (guild: string): Promise<string[]> => {
  const people: string[] = [];
  for (let after = "0"; ;) {
    const page = await discord<Member[]>(
      `/guilds/${guild}/members?limit=1000&after=${after}`,
    );
    people.push(
      ...page.filter(({ user }) => !user.bot).map(({ user }) => user.id),
    );
    if (page.length < 1000) return people;
    after = page.at(-1)!.user.id;
  }
};

const guilds =
  await discord<{ id: string; name: string }[]>("/users/@me/guilds");
for (const guild of guilds) {
  const [people, given] = await Promise.all([
    membersOf(guild.id),
    pb.collection<V2ItemRecord>(V2_ITEM).getFullList({
      filter: pb.filter("server_id = {:server} && source = {:source}", {
        server: guild.id,
        source: giveaway,
      }),
      fields: "user_id",
      requestKey: null,
    }),
  ]);
  const had = new Set(given.map((row) => row.user_id));
  const due = people.filter((id) => !had.has(id));
  console.log(
    `${guild.name}: ${people.length} people, ${had.size} already have theirs, ${due.length} to give.`,
  );
  if (!commit) continue;
  for (const user of due)
    await grantItems(user, guild.id, ["key_dungeon"], { source: giveaway });
}
console.log(commit ? "Done." : "Dry run - nothing given. Add --commit.");
process.exit(0);
