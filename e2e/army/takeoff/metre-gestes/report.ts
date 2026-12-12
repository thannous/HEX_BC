import { readFileSync } from "node:fs";
import { compare, type Box, type Reading, type Report } from "./checks";

// A baseline contributes observations only. No path, HTML, script or image from it is followed.
export function compareRuns(before: Report, run: Report) {
  const differences: string[] = [];
  if (!before.completed) differences.push("Le parcours de référence est incomplet.");
  if (!run.completed) differences.push("Le nouveau parcours est incomplet.");
  const source = before.scenario,
    replay = run.scenario;
  if (!source || !replay) differences.push("Enregistrement incomplet.");
  else {
    if (source.resume !== replay.resume) differences.push("Mode de reprise différent.");
    if (source.screen !== replay.screen) differences.push("Format de fenêtre différent.");
    if (source.length !== replay.length) differences.push("Longueur de référence différente.");
    const from = [...source.vertices, source.label],
      to = [...replay.vertices, replay.label];
    if (
      from.length !== to.length ||
      from.some((p, i) => p.by !== to[i].by || Math.hypot(p.x - to[i].x, p.y - to[i].y) > 0.0001)
    )
      differences.push("Gestes différents sur la feuille.");
  }
  const length = Math.max(before.checkpoints.length, run.checkpoints.length);
  for (let i = 0; i < length; i++) {
    const a = before.checkpoints[i],
      b = run.checkpoints[i];
    if (!a || !b || a.id !== b.id) {
      differences.push("Étape " + (i + 1) + " · " + (a?.id ?? "absente") + " → " + (b?.id ?? "absente"));
      continue;
    }
    const changes = compare(a.view, b.view).filter((c) => !c.ok);
    for (const c of changes) differences.push(b.title + " · " + c.label + " · " + c.expected + " → " + c.actual);
    if (a.checks.length !== b.checks.length) differences.push(b.title + " · nombre de contrôles différent");
    for (const [index, c] of a.checks.entries()) {
      const other = b.checks[index];
      if (other?.label !== c.label || c.ok !== other?.ok)
        differences.push(b.title + " · " + c.label + " · contrôle différent");
    }
  }
  return differences;
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function overlay(v: Reading) {
  const { w, h } = v.viewport;
  const rect = (b: Box, kind: string) =>
    `<rect class="${kind}" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="3"/>`;
  return `<svg class="inspection" aria-hidden="true" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    ${rect(v.sheet, "page")}
    ${v.marks.map((m) => rect(m.box, "mark")).join("")}
    ${v.palette ? rect(v.palette, "panel") : ""}
    ${[...v.draft, ...v.saved.flat()]
      .map((p, i) => {
        const x = v.sheet.x + (p.x * v.sheet.w) / 1000,
          y = v.sheet.y + (p.y * v.sheet.h) / 700;
        return `<circle class="vertex" cx="${x}" cy="${y}" r="12"/><text x="${x}" y="${y + 5}">${i + 1}</text>`;
      })
      .join("")}
    ${v.hit ? `<circle class="hit" cx="${v.hit.x}" cy="${v.hit.y}" r="14"/>` : ""}
  </svg>`;
}

interface Meta {
  revision: string;
  dirty: boolean;
  seconds: number;
  mode: string;
  loop?: boolean;
  status: string;
}
export function renderReport(run: Report, meta: Meta, differences: string[], compared: boolean) {
  const steps = run.checkpoints;
  const checks = steps.flatMap((s) => s.checks);
  const flagged = steps.map(
    (s, i) =>
      s.checks.some((c) => !c.ok) ||
      differences.some((d) => d.startsWith(s.title + " · ") || d.startsWith("Étape " + (i + 1) + " · ")),
  );
  const failed = flagged.indexOf(true);
  const ok = meta.status === "validé";
  const css = readFileSync(new URL("./report.css", import.meta.url), "utf8");
  const rules = steps
    .map(
      (_, i) =>
        `#step${i}:checked ~ nav [for=step${i}]{background:#e2ede9;color:#134e42}#step${i}:checked ~ #panel${i}{display:block}#step${i}:focus-visible ~ nav [for=step${i}]{outline:2px solid #1568ce}`,
    )
    .join("");
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Laboratoire du métreur · Atelier du Parc</title><style>${css}${rules}</style></head>
<body><main>
<header><div><div class="eyebrow">MergeOne / Métrés · ${escape(meta.mode)}${meta.loop ? " · boucle locale" : ""}</div><h1>Atelier du Parc</h1></div>
<div class="total ${ok ? "" : "bad"}"><strong>${ok ? "Parcours validé" : "À examiner"}</strong>
${checks.filter((c) => c.ok).length} / ${checks.length} contrôles · ${meta.seconds} s</div></header>
<p class="intro">Dossier fictif · Chromium · ${escape(meta.revision.slice(0, 9))}${meta.dirty ? " avec modifications locales" : ""} ·
${run.scenario ? '<a href="scenario.json">Scénario</a>' : "Enregistrement incomplet"} · <a href="resultat.json">Résultats JSON</a></p>
${!run.completed ? `<p class="bad">Parcours interrompu · ${escape(run.step)}</p>` : ""}
${
  compared
    ? `<details open><summary>${differences.length ? differences.length + (differences.length > 1 ? " écarts" : " écart") + " avec la référence" : "Résultats métier identiques à la référence"}</summary>
${differences.map((d) => `<p class="bad">${escape(d)}</p>`).join("")}</details>`
    : ""
}
<div class="workbench">
${steps.map((_, i) => `<input type="radio" name="step" id="step${i}" ${i === Math.max(0, failed) ? "checked" : ""}>`).join("")}
<nav aria-label="Étapes"><h2>Parcours</h2>${steps.map((s, i) => `<label class="${flagged[i] ? "bad" : ""}" for="step${i}"><span>${String(i + 1).padStart(2, "0")}</span>${escape(s.title)}</label>`).join("")}</nav>
${steps
  .map(
    ({ title, id, view: v, checks: rows }, i) => `<article id="panel${i}"><h2>${escape(title)}</h2>
<p class="info">Feuille ${v.page} · Poste ${v.poste + 1} · ${v.viewport.w} × ${v.viewport.h} px${v.hit ? " · Appui reçu par " + escape(v.hit.target) : ""}</p>
<input id="show${i}" type="checkbox" checked><label for="show${i}">Inspecter</label>
<span class="legend">Feuille <b>Marques</b> <em>Palette</em> <strong>Appui</strong></span>
<div class="canvas"><a href="${id}.png" title="Ouvrir la capture originale"><img src="${id}.png" alt="${escape(title)}"></a>${overlay(v)}</div>
<table><thead><tr><th>Contrôle</th><th>Attendu</th><th>Observé</th></tr></thead><tbody>
${rows.map((c) => `<tr class="${c.ok ? "" : "bad"}"><td>${c.ok ? "✓" : "×"} ${escape(c.label)}</td><td>${escape(c.expected)}</td><td>${escape(c.actual)}</td></tr>`).join("")}
</tbody></table></article>`,
  )
  .join("")}</div>
<footer>La feuille est repérée depuis son angle supérieur gauche. Les gestes au stylet sont simulés en rejeu. Aucune qualification sur iPad physique.</footer>
</main></body></html>`;
}
