import { afterEach, describe, expect, it } from "bun:test";
import {
  isServerBusy,
  resetServerLock,
  restartNeedsConfirmation,
  withServerLock,
} from "../../modules/minecraft/serverControl";

afterEach(() => resetServerLock());

describe("whether a restart needs someone else to confirm", () => {
  it("goes ahead freely with one person on, or nobody", () => {
    expect(restartNeedsConfirmation(["Pridgey"])).toBe(false);
    expect(restartNeedsConfirmation([])).toBe(false);
  });

  it("asks for a confirmation when anyone else is on", () => {
    expect(restartNeedsConfirmation(["Pridgey", "AyaHimura"])).toBe(true);
  });

  it("asks for a confirmation when the player list couldn't be read", () => {
    // Unknown is not "nobody"
    expect(restartNeedsConfirmation(null)).toBe(true);
  });
});

describe("the start/restart lock", () => {
  it("refuses a second start or restart while one is running", async () => {
    let release = () => {};
    const first = withServerLock(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    expect(isServerBusy()).toBe(true);

    let secondRan = false;
    expect(
      await withServerLock(async () => {
        secondRan = true;
      }),
    ).toBe(false);
    expect(secondRan).toBe(false);

    release();
    expect(await first).toBe(true);
    expect(isServerBusy()).toBe(false);
  });

  it("lets go even when the work throws", async () => {
    await expect(
      withServerLock(async () => {
        throw new Error("boot failed");
      }),
    ).rejects.toThrow("boot failed");
    expect(isServerBusy()).toBe(false);
  });
});
