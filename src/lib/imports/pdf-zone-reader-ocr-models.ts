type OcrAsset = readonly [file: string, size: number, sha256: string];
/** A PaddleOCR model set served under public/ (its directory from public/), its files with their pinned size and sha256. */
type OcrModel = {
  directory: string;
  assets: Record<"detection" | "recognition" | "charactersDictionary", OcrAsset>;
  /** The probability up to which a pixel of the detector's map is no text. Without one, ppu-paddle-ocr's own: 0.002. */
  textThreshold?: number;
};

export type OcrModelName = "v6-small" | "v5-latin";

/** The margins added around each detected text for the recognizer, as shares of its height. */
export const OCR_BOX_PADDING = { paddingVertical: 0.4, paddingHorizontal: 0.6 };

/**
 * PP-OCRv6 small reads the price tables. Its detector spreads a halo around each word: at ppu's own threshold the
 * neighbouring words merge, and it reads worse than PP-OCRv5. 0.2 is its maker's threshold (inference.yml, DBPostProcess).
 *
 * PP-OCRv5 Latin reads the whole plan sheets and the labels printed in a plan's images: there PP-OCRv6 finds few more words
 * and takes one and a half times as long. In a label page's 30 s, it reads two images where PP-OCRv5 reads four.
 */
export const OCR_MODELS: Record<OcrModelName, OcrModel> = {
  "v6-small": {
    directory: "assets/dpgf-ocr/ppocrv6-small-v1/",
    assets: {
      detection: ["det.onnx", 9_880_512, "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e"],
      recognition: ["rec.onnx", 21_159_378, "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634"],
      charactersDictionary: ["dict.txt", 74_947, "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d"],
    },
    textThreshold: 0.2,
  },
  "v5-latin": {
    directory: "assets/dpgf-ocr/ppocrv5-latin-v1/",
    assets: {
      detection: ["det.onnx", 4_826_518, "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d"],
      recognition: ["rec.onnx", 8_042_023, "7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498"],
      charactersDictionary: ["dict.txt", 2616, "ccbcc45730b3fbbd9050c5bc74db6a99067141ef1035e3d14889a84a6b9b1aff"],
    },
  },
};
