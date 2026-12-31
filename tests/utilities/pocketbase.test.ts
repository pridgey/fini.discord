import { expect, test } from "bun:test";
// The file itself: other tests replace the folder's index with a stand-in.
import { pb } from "../../utilities/pocketbase/pocketbase";

test("lookups for different people at the same moment all finish", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: async () => {
      await Bun.sleep(20);
      return Response.json({ items: [], page: 1, perPage: 1, totalItems: 0 });
    },
  });
  const realUrl = pb.baseURL;
  pb.baseURL = server.url.origin;
  try {
    const results = await Promise.allSettled(
      ["1", "2", "3"].map((id) =>
        pb.collection("chat").getFullList({
          filter: pb.filter("user_id = {:id}", { id }),
        }),
      ),
    );
    expect(results.map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
  } finally {
    pb.baseURL = realUrl;
    await server.stop(true);
  }
});
