import type { ButtonHandler } from "../../types/handlers";
import { ButtonInteraction } from "discord.js";
import { handleDungeonClick } from "../../modules/finicards/dungeonClick";
import type { DungeonAction } from "../../modules/finicards/dungeonStore";

export const namespace = "v2_dungeon";

/**
 * `c2` plays hand card 2, `d0` takes door 0, `b1` buys shelf item 1. `w3`
 * spends a coffee on hand card 3: the item dropdown does that now
 * (`finicardDungeonUse.select.ts`), and this keeps a message posted before
 * it working.
 */
const parseAction = (raw: string): DungeonAction | null => {
  if (raw === "retreat" || raw === "leave") return { kind: raw };

  if (raw === "next" || raw === "skip")
    return { kind: "scene", skip: raw === "skip" };

  const index = Number.parseInt(raw.slice(1), 10);
  if (!Number.isInteger(index) || index < 0) return null;

  switch (raw[0]) {
    case "c":
      return { kind: "card", handIndex: index };
    case "d":
      return { kind: "door", index };
    case "b":
      return { kind: "buy", index };
    case "w":
      return { kind: "wake", handIndex: index };
    default:
      return null;
  }
};

/**
 * One click on a dungeon run: a card played, a door taken, something bought,
 * or a walk out. The tonic dropdown is `finicardDungeonTonic.select.ts`.
 */
export const execute: ButtonHandler["execute"] = async (
  interaction: ButtonInteraction,
  args: string[],
) => {
  const [runId, stepRaw, actionRaw] = args;
  await handleDungeonClick(
    interaction,
    runId,
    stepRaw,
    parseAction(actionRaw ?? ""),
  );
};
