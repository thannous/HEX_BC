import "server-only";

import { strToU8, zipSync } from "fflate";
import { chapters, contentsOf, type Block, type Sheet } from "./contents";

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRel = "http://schemas.openxmlformats.org/package/2006/relationships";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/";
const type = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const navy = "203D61";
const muted = "536171";
const green = "196552";
const width = 9300;

// User strings are literal text nodes only. No pasted markup, fields or remote relationships.
function escapeXml(text: string) {
  return text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function run(text: string, size = 22, color = "191E25", bold = false, font = "Arial") {
  const value = escapeXml(text).replace(/\r\n?|\n/g, '</w:t><w:br/><w:t xml:space="preserve">')
    .replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">');
  return `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/>${bold ? "<w:b/>" : ""}
    <w:color w:val="${color}"/><w:sz w:val="${size}"/><w:lang w:val="fr-FR"/></w:rPr>
    <w:t xml:space="preserve">${value}</w:t></w:r>`;
}

function paragraph(body: string, before = 0, after = 100, props = "") {
  return `<w:p><w:pPr>${props}<w:spacing w:before="${before}" w:after="${after}" w:line="290" w:lineRule="auto"/></w:pPr>${body}</w:p>`;
}

const keep = "<w:keepNext/>";
const title = (text: string) => paragraph(run(text, 48, "14171B", false, "Georgia"), 0, 170, keep + '<w:outlineLvl w:val="0"/>');
const heading = (text: string) => paragraph(run(text, 27, navy, true), 230, 110, keep);
const anchor = (name: string, id: number, content: string) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${content}<w:bookmarkEnd w:id="${id}"/>`;
const link = (name: string, content: string) => `<w:hyperlink w:anchor="${name}">${content}</w:hyperlink>`;
const right = `<w:tabs><w:tab w:val="right" w:pos="${width}"/></w:tabs>`;

function block(value: Block) {
  if ("text" in value) {
    return (value.label ? heading(value.label) : "") +
      paragraph(run(value.text, value.label ? 22 : 19, value.label ? "191E25" : muted));
  }
  const widths = value.rows[0].length === 2 ? [2950, 6350] : value.rows[0].length === 4 ? [3900, 1750, 1750, 1900] : [4700, 2400, 2200];
  const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join("");
  const rows = value.rows.map((row, i) => {
    const header = i === 0 && value.header;
    const cells = row.map((text, j) => {
      const fill = header ? navy : i % 2 ? "F9FAFB" : "EFF3F7";
      const label = !value.header && !j;
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[j]}" w:type="dxa"/><w:shd w:fill="${fill}"/></w:tcPr>
        ${paragraph(run(text, 20, header ? "FFFFFF" : label ? navy : "191E25", header || label),
          75, 75, row.length === 4 && j ? '<w:jc w:val="right"/>' : "")}</w:tc>`;
    }).join("");
    return "<w:tr>" + (header ? "<w:trPr><w:tblHeader/></w:trPr>" : "") + cells + "</w:tr>";
  });
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/>
    <w:tblCellMar><w:left w:w="135" w:type="dxa"/><w:right w:w="135" w:type="dxa"/></w:tblCellMar>
    </w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows.join("")}</w:tbl>`;
}

function image(logo: NonNullable<Sheet["logo"]>, id: number) {
  const factor = Math.min(205 / logo.width, 90 / logo.height) * 9525;
  const extent = `cx="${Math.round(logo.width * factor)}" cy="${Math.round(logo.height * factor)}"`;
  return paragraph(`<w:r><w:drawing><wp:inline><wp:extent ${extent}/><wp:docPr id="${id}" name="Logo ${id}"/>
    <a:graphic><a:graphicData uri="${drawing}picture"><pic:pic>
    <pic:nvPicPr><pic:cNvPr id="${id}" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>
    <pic:blipFill><a:blip r:embed="logo${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
    <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
    </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`);
}

const relationship = (id: string, kind: string, target: string) =>
  `<Relationship Id="${id}" Type="${rel}/${kind}" Target="${target}"/>`;
const relationships = (items: string[]) => `<Relationships xmlns="${packageRel}">${items.join("")}</Relationships>`;
const page = (code: string) => `<w:fldSimple w:instr="${code}">${run("1", 18, navy)}</w:fldSimple>`;

export function makeWord(sheets: Sheet[], date: Date) {
  if (!sheets.length) throw new Error("Sélection vide.");
  const parts: Record<string, Uint8Array> = {};
  const links = [relationship("header", "header", "header1.xml"), relationship("footer", "footer", "footer1.xml")];
  const add = (name: string, xml: string) => {
    parts[name] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml);
  };
  const multi = sheets.length > 1;
  let index = 0;
  let toc = title("Modèles et communications") +
    paragraph(run("Cliquez sur le nom d’une fiche pour ouvrir son contenu.", 22, muted)) +
    anchor("Sommaire", 0, heading("Sommaire"));
  let body = "";
  for (const group of contentsOf(sheets)) {
    toc += paragraph(run(group.title, 23, "191E25", true), 180, 55, keep);
    for (const sheet of group.items) {
      const id = ++index;
      const number = String(id).padStart(2, "0");
      // Fiche numbers remain valid even if long messages or edits span several pages.
      const label = sheet.title + (sheet.chapter === "drafts" ? " · " + sheet.detail : "");
      toc += paragraph(link("Fiche" + id, run(number + "     " + label, 21, navy)), 0, 40);
      body += paragraph(run((multi ? number + "    /    " : "") + chapters[sheet.chapter].toUpperCase(), 18, green, true),
        0, 110, keep + (multi ? "<w:pageBreakBefore/>" : ""));
      body += anchor("Fiche" + id, id, title(sheet.title)) + paragraph(run(sheet.detail, 23, muted), 0, 200);
      if (sheet.logo) {
        const name = "media/logo" + id + ".png";
        parts["word/" + name] = Buffer.from(sheet.logo.src.slice("data:image/png;base64,".length), "base64");
        links.push(relationship("logo" + id, "image", name));
        body += image(sheet.logo, id);
      }
      body += sheet.blocks.map(block).join("");
      if (multi) body += paragraph(link("Sommaire", run("Retour au sommaire", 18, navy)), 280);
    }
  }
  add("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>
    <Override PartName="/word/document.xml" ContentType="${type}document.main+xml"/>
    <Override PartName="/word/header1.xml" ContentType="${type}header+xml"/>
    <Override PartName="/word/footer1.xml" ContentType="${type}footer+xml"/></Types>`);
  add("_rels/.rels", relationships([relationship("document", "officeDocument", "word/document.xml")]));
  add("word/_rels/document.xml.rels", relationships(links));
  add("word/header1.xml", `<w:hdr xmlns:w="${word}">${paragraph(run("MERGEONE", 18, navy, true) +
    run("\t" + date.toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "UTC" }), 18, muted), 0, 0, right)}</w:hdr>`);
  add("word/footer1.xml", `<w:ftr xmlns:w="${word}">${paragraph(run("Modèles et communications\t", 18, muted) +
    page("PAGE") + run("  /  ", 18, muted) + page("NUMPAGES"), 0, 0, right)}</w:ftr>`);
  add("word/document.xml", `<w:document xmlns:w="${word}" xmlns:r="${rel}" xmlns:a="${drawing}main"
    xmlns:wp="${drawing}wordprocessingDrawing" xmlns:pic="${drawing}picture"><w:body>${multi ? toc : ""}${body}
    <w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>
    <w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1360" w:right="1303" w:bottom="1300" w:left="1303"
    w:header="680" w:footer="680" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zipSync(parts, { level: 4 });
}
