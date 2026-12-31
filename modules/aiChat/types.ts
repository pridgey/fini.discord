import { Attachment } from "discord.js";
import { ChatModel } from "../../types/PocketbaseTables";
import type { ServerSearch } from "../serverSearch";
import { ReplyContext } from "./formatReplyContext";

export type AIConverseOptions = {
  skipSave?: boolean;
  skipHistory?: boolean;
  skipPersonality?: boolean;
  /**
   * Forces a specific backend instead of honouring the user's /chat-config
   * choice. Used by the one-shot generation commands, which are tuned around
   * a particular model and shouldn't silently change quality when someone
   * flips their chat preference.
   */
  model?: ChatModel;
  /**
   * Turns to use as the conversation so far, in place of the saved history.
   * For evals, which need the same history on every run. Local model only.
   */
  history?: { author: "user" | "bot"; message: string }[];
};

export type AIConverseProps = {
  userID: string;
  message: string;
  server: string;
  attachment?: Attachment;
  /** The message the user replied to, if they replied to one. */
  reply?: ReplyContext;
  /**
   * Searches the messages of the server this was asked in. Only set for a
   * "hey fini" in a server that has it on. Only the local model runs it;
   * Claude just tells people it's there.
   */
  serverSearch?: ServerSearch;
  options?: AIConverseOptions;
};
