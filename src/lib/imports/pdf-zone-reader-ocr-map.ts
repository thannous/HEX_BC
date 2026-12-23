import type { DetectionService } from "ppu-paddle-ocr/web";

/**
 * ppu-paddle-ocr only logs its errors, memory exhausted included, and answers as if the image were blank. Nothing found
 * with an error logged is a failure, not a blank image.
 */
export async function foundOrFailed<T>(read: () => Promise<T[]>): Promise<T[]> {
  const log = console.error;
  let failure: string | undefined;
  console.error = (...details: unknown[]) => {
    failure ??= details.join(" ");
    log(...details);
  };
  try {
    const found = await read();
    if (!found.length && failure !== undefined) throw new Error(failure);
    return found;
  } finally {
    console.error = log;
  }
}

/**
 * ppu-paddle-ocr boxes every pixel of the detector's map above 0.002, whatever the model, and offers no option for it.
 * Clears the pixels up to the model's own threshold first, so that the halo around a word does not join it to the next.
 */
export function cutTextMap(detector: DetectionService, threshold: number) {
  const infer: (...input: unknown[]) => Promise<Float32Array | null> = detector["runInference"].bind(detector);
  detector["runInference"] = async (...input: unknown[]) => {
    const map = await infer(...input);
    if (map) for (let pixel = 0; pixel < map.length; pixel += 1) if (map[pixel] <= threshold) map[pixel] = 0;
    return map;
  };
}
