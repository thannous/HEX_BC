import "server-only";

import { open, rm } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { withAiAccessLock } from "@/lib/ai/access/api-key-store";
import { localChatGptDirectory, ownerKey, writePrivateJson, type ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { conflict } from "@/lib/http/api-response";

import { voiceCloseUnconfirmed } from "./voice-contract";

export const VOICE_RESERVATION_MS = 15 * 60_000;
const reservation = z.object({ id: z.uuid(), expiresAt: z.number().int().positive().nullable() });

async function readReservation(file: string) {
  const handle = await open(file, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const current = reservation.parse(JSON.parse(await handle.readFile("utf8")));
    // Pre-existing reservations with no recorded expiry were written when claimed.
    const expiresAt = current.expiresAt ?? Math.floor((await handle.stat()).mtimeMs) + VOICE_RESERVATION_MS;
    return { ...current, expiresAt };
  } finally {
    await handle.close();
  }
}

const reservationDirectory = async () => path.join(await localChatGptDirectory(), "voice-reservations");
// The reservations belong to this host. Never trace a wildcard over the build directory.
const reservationFile = (directory: string, owner: ChatGptOwner) =>
  path.join(/* turbopackIgnore: true */ directory, ownerKey(owner) + ".json");
export async function voiceReservationExpiry(owner: ChatGptOwner, id: string) {
  const current = await readReservation(reservationFile(await reservationDirectory(), owner));
  return current?.id === id && current.expiresAt > Date.now() ? current.expiresAt : null;
}

/** Store only the owner's opaque local reservation and provider expiry across process restarts. */
export async function claimVoiceReservation(owner: ChatGptOwner, id: string) {
  const directory = await reservationDirectory();
  const file = reservationFile(directory, owner);
  const read = () => readReservation(file);

  const expiresAt = await withAiAccessLock(directory, owner, async () => {
    const current = await read();
    const now = Date.now();
    if (current && current.expiresAt > now) {
      throw conflict(voiceCloseUnconfirmed(current.expiresAt, now));
    }
    const localEnd = now + VOICE_RESERVATION_MS;
    await writePrivateJson(file, { id, expiresAt: localEnd });
    return localEnd;
  });

  return {
    expiresAt,
    setExpiry(expiresAt: number) {
      return withAiAccessLock(directory, owner, async () => {
        if ((await read())?.id === id) await writePrivateJson(file, { id, expiresAt });
      });
    },
    release() {
      return withAiAccessLock(directory, owner, async () => {
        if ((await read())?.id === id) await rm(file, { force: true });
      });
    },
  };
}
