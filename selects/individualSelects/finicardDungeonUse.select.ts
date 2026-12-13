import type { SelectHandler } from "../../types/handlers";
import { StringSelectMenuInteraction } from "discord.js";
import { handleDungeonClick } from "../../modules/finicards/dungeonClick";
import {
  DUNGEON_USE,
  parseUseChoice,
} from "../../modules/finicards/ui/dungeonMessage";

export const namespace = DUNGEON_USE;

/**
 * An item used from a run's dropdown: a coffee to wake a resting card, or a
 * tonic readied (or put back) for the next card played into a fight.
 * `v2_duse:<run>:<step>`.
 */
export const execute: SelectHandler["execute"] = async (
  interaction: StringSelectMenuInteraction,
  args: string[],
) => {
  const [runId, stepRaw] = args;
  await handleDungeonClick(
    interaction,
    runId,
    stepRaw,
    parseUseChoice(interaction.values[0] ?? ""),
  );
};
