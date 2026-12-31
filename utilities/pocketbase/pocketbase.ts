import PocketBase from "pocketbase";

export const pb = new PocketBase(process.env.POCKETBASE_URL || "");

// By default the client cancels a request when a similar one starts, even for
// a different user. That suits a search box, not a bot: two people talking to
// Fini at once got an error for one of them.
pb.autoCancellation(false);
