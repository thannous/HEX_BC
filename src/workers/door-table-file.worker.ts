import { readDoorTableFile, type DoorTableKind, type DoorTableSelection } from "../lib/takeoff/door-schedule-import";

export type DoorTableWorkerRequest = {
  file: File;
  kind: DoorTableKind;
  selection?: DoorTableSelection[];
};

self.onmessage = async ({ data }: MessageEvent<DoorTableWorkerRequest>) => {
  try {
    self.postMessage(await readDoorTableFile(data.file, data.kind, data.selection));
  } catch {
    self.postMessage({ refusal: "Le fichier n’a pas pu être lu." });
  }
};
