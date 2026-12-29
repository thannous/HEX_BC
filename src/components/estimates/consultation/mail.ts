import type { sellerDocument } from "@/lib/estimates/consultation/drafts";

type Document = NonNullable<ReturnType<typeof sellerDocument>>;

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", "<br>");

export function messageHtml(doc: Document, embedded = false) {
  const content = doc.parts.map((line, i) => doc.headings.includes(i) ? "<strong>" + escape(line) + "</strong>" : escape(line)).join("<br>");
  const body = '<div style="font:13px/1.55 Arial,sans-serif;white-space:pre-wrap">' + content + '</div>';
  if (!doc.logo || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(doc.logo)) return body;
  return body + '<br><img width="140" alt="Logo" src="' + (embedded ? "cid:signature@mergeone.local" : doc.logo) + '">';
}

function encode(text: string) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const wrap = (s: string) => s.match(/.{1,76}/g)?.join("\r\n") ?? "";

// Local draft only. The validated address is optional and never used for a network request.
export function draftFile(doc: Document) {
  const boundary = "part-" + crypto.randomUUID();
  const subject = Array.from(doc.subject).reduce<string[]>((lines, char) => {
    if (encode(lines.at(-1) + char).length > 56) lines.push("");
    lines[lines.length - 1] += char;
    return lines;
  }, [""]).map(s => "=?UTF-8?B?" + encode(s) + "?=").join("\r\n ");
  const parts = ["X-Unsent: 1", ...(doc.address && !/[\r\n]/.test(doc.address) ? ["To: " + doc.address] : []),
    "Subject: " + subject, "MIME-Version: 1.0",
    'Content-Type: multipart/related; boundary="' + boundary + '"', "",
    "--" + boundary, "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "",
    wrap(encode(messageHtml(doc, true)))];
  const image = doc.logo?.match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+=*)$/);
  if (image) parts.push("--" + boundary, "Content-Type: " + image[1], "Content-ID: <signature@mergeone.local>",
    "Content-Disposition: inline", "Content-Transfer-Encoding: base64", "", wrap(image[2]));
  parts.push("--" + boundary + "--", "");
  return new Blob([parts.join("\r\n")], { type: "message/rfc822" });
}
