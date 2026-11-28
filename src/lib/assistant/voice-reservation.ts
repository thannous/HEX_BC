import "server-only";

import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { withAiAccessLock } from "@/lib/ai/access/api-key-store";
import { localChatGptDirectory, ownerKey, writePrivateJson, type ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { conflict } from "@/lib/http/api-response";

import { VOICE_CLOSE_UNCONFIRMED } from "./voice-contract";

const reservation = z.object({ id: z.uuid(), expiresAt: z.number().int().positive().nullable() });

async function readReservation(file: string) {
  try { return reservation.parse(JSON.parse(await readFile(file, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const reservationDirectory = async () => path.join(await localChatGptDirectory(), "voice-reservations");
const reservationFile = (directory: string, owner: ChatGptOwner) => path.join(directory, ownerKey(owner) + ".json");
const active = (current: z.infer<typeof reservation> | null) =>
  current && (current.expiresAt === null || current.expiresAt > Date.now());

export async function hasVoiceReservation(owner: ChatGptOwner, id: string) {
  const current = await readReservation(reservationFile(await reservationDirectory(), owner));
  return current?.id === id && !!active(current);
}

/** Store only the owner's opaque local reservation and provider expiry across process restarts. */
export async function claimVoiceReservation(owner: ChatGptOwner, id: string) {
  const directory = await reservationDirectory();
  const file = reservationFile(directory, owner);
  const read = () => readReservation(file);

  await withAiAccessLock(directory, owner, async () => {
    const current = await read();
    if (active(current)) {
      throw conflict(VOICE_CLOSE_UNCONFIRMED);
    }
    await writePrivateJson(file, { id, expiresAt: null });
  });

  return {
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
