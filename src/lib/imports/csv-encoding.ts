import { decodeTextFile } from "@/lib/text/delimited";

const UTF8_MARK = [0xef, 0xbb, 0xbf] as const;

/**
 * A web page or XML workbook, a SYLK, a DIF, an RTF or a SocialCalc text: SheetJS knows them by their first bytes, which
 * a mark would hide. A SYLK goes on with one of its records (« P;PGeneral »), not with a line of a table (« A;Tube »).
 */
const OTHER_TEXT_FORMAT = /^(?:\s*<|ID;P[^\r\n]*[\r\n]+[BCFOPW];[A-Z][^a-z]|TABLE\r?\n|\{\\rtf|socialcalc:version:)/;

/**
 * The bytes of an uploaded table, ready for SheetJS. It reads a delimited text without a byte order mark as Latin-1:
 * the accents of a UTF-8 CSV come out wrong (« coudÃ© »), and so do the « € » and « ’ » of a Windows-1252 one. Such a
 * text is given back in UTF-8 with its mark, decoded as the browser's CSV worker does. Anything SheetJS already reads
 * right (ASCII, plain Latin-1, a marked text, a workbook) comes back untouched.
 */
export function withReadableCsvEncoding(bytes: ArrayBuffer): ArrayBuffer {
  const view = new Uint8Array(bytes);
  if (!view.some((byte) => byte >= 0x80)) return bytes;

  const marked = UTF8_MARK.every((byte, index) => view[index] === byte)
    || (view[0] === 0xff && view[1] === 0xfe) || (view[0] === 0xfe && view[1] === 0xff);
  // A NUL is no CSV character: a workbook, or UTF-16 without its mark.
  if (marked || view.includes(0)) return bytes;
  if (OTHER_TEXT_FORMAT.test(new TextDecoder("latin1").decode(view.subarray(0, 1024)))) return bytes;

  const { text, encoding } = decodeTextFile(view);
  // Latin-1 and Windows-1252 only differ there.
  if (encoding === "windows-1252" && !view.some((byte) => byte >= 0x80 && byte <= 0x9f)) return bytes;
  const encoded = encoding === "utf-8" ? view : new TextEncoder().encode(text);
  const readable = new Uint8Array(UTF8_MARK.length + encoded.length);
  readable.set(UTF8_MARK);
  readable.set(encoded, UTF8_MARK.length);
  return readable.buffer;
}
