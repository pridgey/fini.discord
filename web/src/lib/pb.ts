import PocketBase from "pocketbase";
import type { CardRow, Definition } from "./types";

const url = (import.meta.env.VITE_POCKETBASE_URL as string | undefined) ?? "";

export const configured = !!url;
export const pb = new PocketBase(url);
// Several lists load at once; the client would cancel all but the last.
pb.autoCancellation(false);

const PENDING_KEY = "finicards.signin";

/** A sign-in that could not start, with a message fit to show the visitor. */
export class SignInError extends Error {}

type Pending = { state: string; verifier: string; redirect: string; hash: string };

/**
 * Leaves for Discord's consent page in this same tab; `finishSignIn` picks up
 * on the way back. Not Pocketbase's pop-up flow: phones block the pop-up, or
 * suspend this page behind it and drop the connection the answer arrives on.
 * The redirect, `<site>/`, must be listed on the Discord application.
 */
export const signInWithDiscord = async (): Promise<void> => {
  const methods = await pb
    .collection("users")
    .listAuthMethods()
    .catch((error: { status?: number }) => {
      throw new SignInError(
        error?.status === 429
          ? "The login server is busy. Please try again in a while."
          : error?.status
            ? `The login server had a problem (error ${error.status}). Please try again.`
            : "Couldn't reach the login server. An ad blocker, Brave Shields, a VPN or the network may be blocking it.",
      );
    });
  const provider = methods.oauth2.providers.find((item) => item.name === "discord");
  if (!provider) throw new SignInError("Discord sign-in is not set up.");
  const redirect = `${location.origin}/`;
  const pending: Pending = {
    state: provider.state,
    verifier: provider.codeVerifier,
    redirect,
    hash: location.hash,
  };
  // Not sessionStorage: Discord's app may hand the answer to a new tab.
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    throw new SignInError(
      "This browser is blocking site storage, which sign-in needs. Allow cookies for this site and try again.",
    );
  }
  const target = new URL(provider.authURL);
  target.searchParams.set("scope", "identify");
  target.searchParams.set("redirect_uri", redirect);
  location.assign(target.href);
};

const readPending = (): Pending | null => {
  try {
    const saved = localStorage.getItem(PENDING_KEY);
    localStorage.removeItem(PENDING_KEY);
    return saved ? (JSON.parse(saved) as Pending) : null;
  } catch {
    return null;
  }
};

const completeSignIn = async (): Promise<string> => {
  const params = new URLSearchParams(location.search);
  const state = params.get("state");
  const code = params.get("code");
  const denied = params.get("error");
  if (!state || (!code && !denied)) return "";
  const pending = readPending();
  history.replaceState(null, "", location.pathname + (pending?.hash ?? ""));
  if (denied === "access_denied") return "Sign-in was cancelled.";
  if (!code || !pending || pending.state !== state) return "Sign-in did not finish. Please try again.";
  try {
    await pb.collection("users").authWithOAuth2Code("discord", code, pending.verifier, pending.redirect);
    return "";
  } catch {
    return "Discord sign-in failed. Please try again.";
  }
};

let finishing: Promise<string> | undefined;

/**
 * Completes a sign-in when Discord has just sent the visitor back. Gives the
 * message to show if it failed, otherwise "". A code works once, so repeat
 * calls share the first one's result.
 */
export const finishSignIn = (): Promise<string> => (finishing ??= completeSignIn());

export const signOut = (): void => pb.authStore.clear();

/**
 * Where a mailbox file is loaded from. On the deployed site that is the CDN
 * (`api/file.ts`), so pictures do not spend the visitor's hourly allowance of
 * requests to the mailbox; in development there is no CDN, and the mailbox is
 * asked directly.
 */
const fileUrl = (record: { id: string; collectionId: string }, name: string): string => {
  if (!name) return "";
  if (import.meta.env.DEV) return pb.files.getURL(record, name);
  return `/api/file?p=${record.collectionId}/${record.id}/${encodeURIComponent(name)}`;
};

export type Viewer = { id: string; name: string; avatar: string };

export const viewer = (): Viewer | null => {
  const record = pb.authStore.record;
  if (!pb.authStore.isValid || !record) return null;
  return {
    id: record.id,
    name: (record.name as string) || "Player",
    avatar: fileUrl(record, (record.avatar as string) ?? ""),
  };
};

export const artUrl = (definition: Definition): string => fileUrl(definition, definition.art);

export const faceUrl = (card: CardRow): string => fileUrl(card, card.face);

export const animationUrl = (card: CardRow): string => fileUrl(card, card.animation);

/**
 * Development only: `?token=...` signs in with a token made by hand, because
 * a local mailbox has no Discord application to sign in through. The whole
 * branch is dropped from a production build.
 */
export const devSignIn = async (): Promise<void> => {
  if (!import.meta.env.DEV) return;
  const token = new URLSearchParams(location.search).get("token");
  if (!token) return;
  pb.authStore.save(token, null);
  await pb.collection("users").authRefresh();
  history.replaceState(null, "", location.pathname + location.hash);
};
