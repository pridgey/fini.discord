import { REST, Routes } from "discord.js";
import { searchServers } from "../modules/serverSearch/config";
import { getCommandFiles } from "../utilities/interactionFiles/getInteractionFiles";

const registerAllCommands = async () => {
  try {
    console.log("====== REGISTER COMMANDS ======");
    console.group();

    // The same loader the bot uses, so what's registered is what it runs.
    const { files, handlers } = await getCommandFiles();

    console.log("Found Command Files:", { commandFiles: files });
    console.log("");

    // Utilize discord's REST module for registering commands
    const rest = new REST().setToken(process.env.FINI_TOKEN || "");

    // Fini client ID
    const clientId = process.env.FINI_CLIENTID || "";
    // Gekin guild ID
    const gekin_guildId = process.env.GEKIN_SERVERID || "";
    // League of really good friends guild ID
    const league_guildId = process.env.LEAGUE_SERVERID || "";

    const commandData = handlers.map((command) => command.data.toJSON());

    console.log("Command Data:", {
      commandData: commandData.map((cd) => cd.name).join(", "),
    });
    console.log("");

    rest.on("rateLimited", (res) => console.log("OnRateLimited:", { res }));

    // Now register the commands for the guilds
    const response_gekin = await rest.put(
      Routes.applicationGuildCommands(clientId, gekin_guildId),
      {
        body: commandData,
      },
    );

    console.log("Registered Commands", { guild: "gekin", response_gekin });
    console.log("");

    const response_league = await rest.put(
      Routes.applicationGuildCommands(clientId, league_guildId),
      {
        body: commandData,
      },
    );

    console.log("Registered Commands", { guild: "league", response_league });
    console.log("");

    // Anywhere else messages are searchable gets just /server-search, so
    // people there can opt out.
    const searchCommand = commandData.filter(
      ({ name }) => name === "server-search",
    );
    for (const guildId of searchServers()) {
      if (guildId === gekin_guildId || guildId === league_guildId) continue;
      await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
        body: searchCommand,
      });
      console.log("Registered /server-search only", { guildId });
    }
    console.groupEnd();
  } catch (err) {
    console.error(`Error registering commands (${Date.now()}):`, { err });
    console.error(" ");
  }
};

registerAllCommands();
