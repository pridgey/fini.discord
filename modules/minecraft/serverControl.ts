import { exec } from "child_process";
import { Rcon } from "rcon-client";
import { getServerStatus, MINECRAFT_PORT } from "./checkServerStatus";
import { getPublicIP } from "./getPublicIp";
import { MINECRAFT_SERVER_DIR } from "./minecraft.config";
import { ensureNeoForgeInstalled } from "./neoforgeInstaller";
import { rconConfig } from "./rcon.config";
import {
  describeOutcome,
  ensureService,
  type ServiceName,
} from "./serviceHealth";
import {
  getLogMarker,
  isScreenSessionAlive,
  SCREEN_SESSION,
  waitForServerReady,
} from "./waitForServerReady";

/**
 * Starting, stopping and restarting the Minecraft server from Discord.
 *
 * The Start Server button and /minecraft-restart both end up here, and they
 * share one lock: two boots racing would start a second `screen -dmS
 * minecraft` against the same world, and a Start pressed while a restart is
 * between its stop and its start would do exactly that.
 */

export type SendStatus = (content: string) => Promise<void>;

let busy = false;

/** Whether a start or restart is under way right now. */
export const isServerBusy = () => busy;

/**
 * Runs `work` holding the lock. Returns false, without running it, when
 * another start or restart already holds it.
 */
export const withServerLock = async (
  work: () => Promise<void>,
): Promise<boolean> => {
  if (busy) return false;
  busy = true;
  try {
    await work();
  } finally {
    busy = false;
  }
  return true;
};

/** For tests: drop the lock as if nothing were running. */
export const resetServerLock = () => {
  busy = false;
};

/**
 * Whether a restart can go ahead on the requester's word alone.
 *
 * Discord accounts aren't tied to Minecraft names, so "the requester is the
 * only one on" can't be checked. "Only one person is on" is the stand-in:
 * nobody else is there to be kicked. Null (the list couldn't be read) needs
 * confirming too: unknown isn't "nobody", the same rule the monitor follows.
 */
export const restartNeedsConfirmation = (humans: string[] | null): boolean =>
  humans === null || humans.length > 1;

/** How long a confirm button stays good. A stale one shouldn't kick anyone. */
export const CONFIRM_WINDOW_MS = 10 * 60 * 1000;

/** How long the stop may take before giving up on it. */
const STOP_TIMEOUT_MS = 3 * 60 * 1000;
const STOP_POLL_MS = 2000;
/** Warning given in game before the server goes down. */
const RESTART_WARNING_MS = 10 * 1000;

/**
 * Stops the server and waits until it's really gone: the screen session has
 * ended and nothing is listening on the game port. A new `screen -dmS
 * minecraft` before then would stand next to the old one.
 *
 * Never kills the JVM. A hung server is left for a person to look at, since
 * a forced kill mid-save is how worlds get corrupted.
 */
export const stopServer = async (warning: string): Promise<boolean> => {
  try {
    const rcon = await Rcon.connect(rconConfig);
    await rcon.send(`say §c${warning}`);
    await Bun.sleep(RESTART_WARNING_MS);
    await rcon.send("stop");
    await rcon.end().catch(() => {});
  } catch (error) {
    console.error("RCON stop failed, falling back to screen:", error);
    exec(`screen -S ${SCREEN_SESSION} -X stuff "stop\n"`);
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < STOP_TIMEOUT_MS) {
    await Bun.sleep(STOP_POLL_MS);
    const [screenAlive, portOpen] = await Promise.all([
      isScreenSessionAlive(),
      getServerStatus(),
    ]);
    if (!screenAlive && !portOpen) return true;
  }
  return false;
};

/**
 * Boots the server and reports along the way: NeoForge, launch, load, the
 * helper services, and where to connect. Moved here from the Start Server
 * button so a restart boots the same way.
 */
export const bootServer = async (sendStatus: SendStatus): Promise<void> => {
  try {
    // A pack update can bump the NeoForge version without the libraries for
    // it being installed, which startserver.sh won't catch on its own
    const { version, didInstall } = await ensureNeoForgeInstalled((message) =>
      sendStatus(`⚙️ ${message}`),
    );

    if (didInstall) {
      await sendStatus(`✅ NeoForge ${version} installed. Starting server...`);
    }

    // Anything already in latest.log belongs to a previous boot
    const logMarker = await getLogMarker();

    await new Promise<void>((resolve, reject) => {
      exec(
        `cd ${MINECRAFT_SERVER_DIR} && ATM10_RESTART=false screen -dmS ${SCREEN_SESSION} ./startserver.sh`,
        (error) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });

    await sendStatus(
      "⏳ Launched. Loading mods — this usually takes a few minutes...",
    );

    const result = await waitForServerReady({ logMarker });
    const minutes = (result.elapsedMs / 60000).toFixed(1);

    if (result.status === "failed") {
      await sendStatus(
        `❌ The server failed to boot after ${minutes} minutes: **${result.reason}**.\nCheck \`logs/latest.log\` for details.`,
      );
      return;
    }

    if (result.status === "timeout") {
      await sendStatus(
        `⚠️ The server is still loading after ${minutes} minutes and hasn't reported itself ready. It may still come up — check \`logs/latest.log\`.`,
      );
      return;
    }

    const publicIp = await getPublicIP();

    /*
     * Both helpers are separate long-lived processes that nothing here
     * launches, and losing one is quiet: a misconfigured monitor left the
     * server up all night while looking healthy. So start them if needed and
     * report what state they are actually in, rather than claiming
     * monitoring is active and hoping.
     */
    const services: ServiceName[] = ["monitor", "bot"];
    const serviceLines: string[] = [];
    for (const service of services) {
      try {
        serviceLines.push(
          describeOutcome(service, await ensureService(service, process.cwd())),
        );
      } catch (error) {
        console.error(`Failed to check the ${service} service:`, error);
        serviceLines.push(`❔ Couldn't check the ${service} service`);
      }
    }

    await sendStatus(
      [
        `✅ Minecraft server started successfully in ${minutes} minutes!`,
        ...serviceLines,
        "",
        `Connect at: \`${publicIp}:${MINECRAFT_PORT}\``,
      ].join("\n"),
    );
  } catch (error) {
    console.error("Error starting Minecraft server:", error);
    await sendStatus(
      "❌ Failed to start the Minecraft server. Please check the logs.",
    );
  }
};

/** Stops the server, then boots it again. Call it holding the lock. */
export const restartServer = async (sendStatus: SendStatus): Promise<void> => {
  await sendStatus("🔁 Warning players in game, then stopping the server...");

  const stopped = await stopServer(
    "Server restarting in 10 seconds (requested from Discord).",
  );

  if (!stopped) {
    await sendStatus(
      "❌ The server didn't shut down within 3 minutes, so it wasn't started again. It may be hung; someone needs to look at it on the host.",
    );
    return;
  }

  await sendStatus("🛑 Server stopped. Starting it back up...");
  await bootServer(sendStatus);
};
