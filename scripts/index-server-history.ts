/**
 * Imports a server's past messages into the search index.
 *
 * Usage:
 *   bun --env-file=.env run scripts/index-server-history.ts              (the past year)
 *   bun --env-file=.env run scripts/index-server-history.ts --days 730
 *   bun --env-file=.env run scripts/index-server-history.ts --rebuild    (after changing how messages are grouped or written)
 *
 * Safe to stop and run again, and to run while the bot is up: it carries on
 * from where it got to. Asking for more days continues further back. Needs the
 * embedding server from `npm start`; without it messages are still saved, and
 * the bot embeds them later.
 */
import { Client, GatewayIntentBits } from "discord.js";
import { parseArgs } from "node:util";
import { daysAgo } from "../modules/serverSearch/chunks";
import { searchServers } from "../modules/serverSearch/config";
import { embedWaiting } from "../modules/serverSearch/embed";
import { lastRefreshKey } from "../modules/serverSearch/live";
import { searchStore } from "../modules/serverSearch/store";
import {
  importChannel,
  listPublicChannels,
  syncPeople,
} from "../modules/serverSearch/sync";

const { values } = parseArgs({
  options: {
    days: { type: "string", default: "365" },
    rebuild: { type: "boolean", default: false },
  },
});
const days = Number(values.days);
if (!(days > 0)) throw new Error("--days must be a number above 0");

const store = searchStore();
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});
const ready = new Promise((resolve) => client.once("clientReady", resolve));
await client.login(process.env.FINI_TOKEN);
await ready;

try {
  for (const guildId of searchServers()) {
    const guild = await client.guilds.fetch(guildId);
    const started = Date.now();
    // The bot's own catch-up covers anything posted after this. Set on the
    // first run only, so stopping and resuming days later leaves no gap.
    if (!store.getMeta(lastRefreshKey(guildId))) {
      store.setMeta(lastRefreshKey(guildId), String(started));
    }
    await syncPeople(guild, store);
    const channels = await listPublicChannels(guild);
    console.log(`${channels.length} public channels and threads`);

    // A few at once: Discord limits each channel separately.
    const queue = [...channels];
    let read = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let channel; (channel = queue.shift());) {
          store.rememberChannel(
            guildId,
            channel.id,
            channel.isThread() ? channel.parentId : null,
          );
          const count = await importChannel(
            client,
            store,
            guildId,
            channel.id,
            daysAgo(days),
          );
          read += count;
        }
      }),
    );
    if (values.rebuild) store.rebuildAll(guildId);
    const { count } = store.countMessages(guildId);
    console.log(
      `Read ${read} messages in ${Math.round((Date.now() - started) / 1000)}s; ${count} stored`,
    );
  }
} finally {
  await client.destroy();
}

const total = store.countWaiting();
const started = Date.now();
for (let done = 0; done < total;) {
  const batch = await embedWaiting(store, 320);
  if (!batch) break;
  done += batch;
  const rate = done / ((Date.now() - started) / 1000);
  console.log(
    `Embedded ${done}/${total}, about ${Math.ceil((total - done) / rate / 60)} min left`,
  );
}
store.close();
process.exit(0);
