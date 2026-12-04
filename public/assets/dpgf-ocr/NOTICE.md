# DPGF PDF OCR

## OpenTakeoff source

Copyright 2026 Kentucky AI and the OpenTakeoff contributors. MergeOne adapts portions of the OpenTakeoff v1.0.16 sources at `79de822055bcd2e114d227090799f898a1975a33` which are byte-identical to their separate Apache‑2.0 publication at `84c7f48e458f6cd74f694e3a970dd011c73a8f2e`. The Apache‑2.0 grant for those published bytes is used here. The copied notices and modifications are identified in the affected source files. [OpenTakeoff NOTICE](./licenses/OpenTakeoff-NOTICE.txt) · [Apache‑2.0](./licenses/Apache-2.0.txt) · [Apache release](https://github.com/Kentucky-ai/opentakeoff/releases/tag/apache-2.0-final)

| v1.0.16 path under `frontend/src/lib/os/` | Apache tag path under `web/src/lib/` | Identical Git blob | MergeOne change |
| --- | --- | --- | --- |
| `textlines.ts` | `textlines.ts` | `40809ac2b69490ced8f9fef052ae4cf1ebb3282e` | Retain positioned tokens and confidence. Bind DPGF cells to fixed physical columns. |
| `ocr/rasterize.ts` | `ocr/rasterize.ts` | `3f1996e926bc5f04e655dc614ed1c2dfcab1bd9d` | Render one bounded viewport selection and release its canvas on completion or cancellation. |
| `ocr/ink.ts` | `ocr/ink.ts` | `a2abc3d0bed133b844d60d4fd10dba8da248e097` | Extract the ink conversion and its local constants. |
| `ocr/splitRecognize.ts` | `ocr/splitRecognize.ts` | `19b6105d9c16823c51eb2203e2ad002634b467d8` | Detect on the original image, recognize its ink copy and return individual boxes and confidence. |
| `ocr/workerCore.ts` | `ocr/workerCore.ts` | `fd3f1df71f5a781ad4a99c9220c655547704e0dd` | Keep model integrity checks and configure the WebAssembly runtime before loading the SDK. Pin a French-capable recognizer. |

## Model assets

PaddlePaddle authors distribute PP‑OCRv5 mobile detection and Latin recognition under Apache‑2.0. The ONNX assets below are the original files from the pinned model repositories. The dictionary contains the `PostProcess.character_dict` sequence from the pinned Latin model's `inference.yml`, one UTF‑8 entry per line in model order including repeated entries. It supports accented French text and `²`, `³`, `€` and commas. [PP‑OCRv5 mobile detector](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/tree/e6f4fa85f00e168c862bc462aebca69eef9b3d3d) · [PP‑OCRv5 mobile Latin recognizer](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/tree/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f) · [Latin dictionary source](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/blob/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/inference.yml)

| Asset | Bytes | SHA‑256 |
| --- | ---: | --- |
| `ppocrv5-latin-v1/det.onnx` | 4,826,518 | `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d` |
| `ppocrv5-latin-v1/rec.onnx` | 8,042,023 | `7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498` |
| `ppocrv5-latin-v1/dict.txt` | 2,616 | `ccbcc45730b3fbbd9050c5bc74db6a99067141ef1035e3d14889a84a6b9b1aff` |

## Browser runtime

- `ppu-paddle-ocr` 6.6.0 and `ppu-ocv` 4.0.1, PT. Perkasa Pilar Utama. [PaddleOCR SDK MIT](./licenses/ppu-paddle-ocr-MIT.txt) · [Canvas library MIT](./licenses/ppu-ocv-MIT.txt)
- `onnxruntime-web` 1.31.1, Microsoft Corporation. The lockfile pins the npm package. Next.js serves the WebAssembly file from the exact installed package. [ONNX Runtime MIT](./licenses/onnxruntime-MIT.txt) · [Microsoft third-party notices](https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt)
