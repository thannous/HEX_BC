import type { Address } from "postal-mime";

export type EmailPreview = {
  subject: string;
  from: string;
  to: string;
  date: string;
  text: string;
  cc: string;
  html?: string;
  attachments: EmailAttachment[];
};

export type EmailAttachment = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  content: Uint8Array | null;
};

function formatEmailDate(value?: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

function formatAddress(address?: Address | null): string {
  if (!address) return "";
  if (address.group) return formatAddressList(address.group);
  const name = address.name?.trim();
  const email = address.address?.trim();
  if (name && email) return `${name} <${email}>`;
  return name || email || "";
}

function formatAddressList(value?: Address | Address[] | null): string {
  if (!value) return "";
  const list = Array.isArray(value) ? value : [value];
  return list.map(formatAddress).filter(Boolean).join(", ");
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value)) return new Uint8Array(value);
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  return null;
}

export function attachmentBlob(bytes: Uint8Array, type: string) {
  const view = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes.slice();
  return new Blob([view], { type });
}

export const MAIL_LIMIT = 16 * 1024 ** 2;
export const MAIL_TOO_LARGE = "La lecture des courriels est limitée à 16 Mo. Téléchargez le fichier original.";
export class MailReadError extends Error {
  code = "DOCUMENT_UNREADABLE";
  constructor(message = "Courriel illisible ou incomplet. Vérifiez le fichier EML original.") {
    super(message);
  }
}

// A tokenizer never instantiates DOM elements, follows links or loads resources.
async function readableHtml(html: string) {
  if (html.length > 2_000_000) throw new MailReadError("Le corps HTML du courriel est trop volumineux.");
  const { Parser } = await import("htmlparser2");
  const skip = new Set(["head", "script", "style", "template", "iframe", "object", "svg", "noscript", "title"]);
  const line = new Set(["br", "li", "tr", "div", "blockquote", "section", "ul", "ol"]);
  const paragraph = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);
  const chunks: string[] = [];
  let hidden = 0;
  let depth = 0;
  let breaks = 0;
  let pre = 0;
  // Word and Excel write each cell as a paragraph: its first and last boundaries must not break the row.
  // Those between two paragraphs stay, since many messages sit in the cell of a layout table.
  let cellStart = false;
  function boundary(tag: string) {
    if (cellStart) return;
    if (paragraph.has(tag)) breaks = 2;
    else if (line.has(tag)) breaks = Math.max(1, breaks);
  }
  function append(text: string) {
    if ((breaks || cellStart) && !text.trim()) return;
    if (breaks) chunks.push("\n".repeat(breaks));
    chunks.push(breaks ? text.trimStart() : text);
    breaks = 0;
    cellStart = false;
  }
  new Parser({
    onopentag(tag, attrs) {
      if (++depth > 256) throw new MailReadError("Le format HTML du courriel est trop complexe.");
      if (hidden || skip.has(tag) || attrs.hidden !== undefined || attrs["aria-hidden"] === "true"
        || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style ?? "")) {
        hidden++;
        return;
      }
      boundary(tag);
      if (tag === "td" || tag === "th") cellStart = true;
      if (tag === "pre") pre++;
      if (tag === "li") append("- ");
    },
    onclosetag(tag) {
      depth--;
      if (hidden) { hidden--; return; }
      if (tag === "pre") pre--;
      if (tag === "td" || tag === "th") {
        if (!cellStart) breaks = 0;
        cellStart = false;
        chunks.push("\t");
      }
      boundary(tag);
    },
    ontext(text) {
      if (!hidden) append(pre ? text : text.replace(/\s+/gu, " "));
    },
  }).end(html);
  return chunks.join("").split("\n").map(line => line.trimEnd()).join("\n").trim();
}

export async function decodeEmail(buffer: ArrayBuffer | Uint8Array, scope: "dossier" | "supplier" = "dossier"): Promise<EmailPreview> {
  const dossier = scope === "dossier";
  if (dossier && buffer.byteLength > MAIL_LIMIT) throw new MailReadError(MAIL_TOO_LARGE);
  try {
    const { default: PostalMime } = await import("postal-mime");
    const parser = new PostalMime(dossier ? {
      maxNestingDepth: 32, maxPartCount: 256, maxHeadersSize: 512 * 1024, forceRfc822Attachments: true,
    } : {});
    const parsed = await parser.parse(buffer);
    if (dossier && !parsed.headers.some(header => /^(from|subject|date|to|message-id|cc|sender)$/.test(header.key))) {
      throw new MailReadError();
    }
    const attachments = (parsed.attachments ?? []).map((attachment, index) => {
      const content = toUint8Array(attachment.content);
      const filename = attachment.filename?.trim() || `piece-jointe-${index + 1}`;
      return {
        id: `${index}-${filename}`, filename,
        mimeType: attachment.mimeType?.trim() || "application/octet-stream",
        size: content?.byteLength ?? 0, content,
      };
    });
    const text = parsed.text?.trim() || (dossier && parsed.html ? await readableHtml(parsed.html) : "");
    if (dossier && ((!text && !attachments.length) || text.includes("\0"))) throw new MailReadError();
    if (dossier && text.length > 2_000_000) throw new MailReadError("Le texte du courriel est trop volumineux.");
    return {
      subject: parsed.subject?.trim() || "(Sans objet)",
      from: formatAddressList(parsed.from),
      to: formatAddressList(parsed.to),
      cc: formatAddressList(parsed.cc),
      date: formatEmailDate(parsed.date ?? undefined),
      text, attachments,
      ...(!dossier && { html: parsed.html?.trim() || "" }),
    };
  } catch (error) {
    if (error instanceof MailReadError) throw error;
    if (error instanceof Error && "code" in error && String(error.code).startsWith("EMAX")) {
      throw new MailReadError("Ce courriel contient trop de parties ou des en-têtes trop volumineux.");
    }
    throw new MailReadError();
  }
}

/** No routing headers, recipients, HTML, attachment data or nested messages in model inputs. */
export function emailEvidence(mail: EmailPreview) {
  return [`Objet du courriel : ${mail.subject.slice(0, 500)}`, mail.text].join("\n\n");
}
