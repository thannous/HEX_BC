/** The PP-OCRv5 Latin models served under public/ (path from public/), with their pinned size and sha256. */
export const OCR_MODEL_DIRECTORY = "assets/dpgf-ocr/ppocrv5-latin-v1/";
export const OCR_MODEL_ASSETS = {
  detection: ["det.onnx", 4_826_518, "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d"],
  recognition: ["rec.onnx", 8_042_023, "7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498"],
  charactersDictionary: ["dict.txt", 2616, "ccbcc45730b3fbbd9050c5bc74db6a99067141ef1035e3d14889a84a6b9b1aff"],
} as const;
