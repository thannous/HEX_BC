import { randomUUID } from "node:crypto";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { querySql } from "../local/calculation-gate-support";
import { waitForHydration } from "./hydration-support";
import { expect } from "e2e";
import { armyTest } from "./fixtures";

// TI-859. A dedicated owner: the company's templates and the member's own are per-tenant and per-account state.
armyTest("MAIL01 the office prepares the client mail of a quote from the standard, company and personal templates, and nothing is sent", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const { tenantId, userId } = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "MAIL01" });
  const project = randomUUID(), customer = randomUUID(), contact = randomUUID(), version = randomUUID();
  await querySql(`begin;
    update public.profiles set full_name = 'Camille Durand', job_title = 'Chargée d’affaires', phone = '01 23 45 67 89' where id = '${userId}';
    insert into public.customers(id, tenant_id, name) values ('${customer}', '${tenantId}', 'Régie des Rives');
    insert into public.customer_contacts(id, tenant_id, customer_id, last_name, first_name, civility, email)
      values ('${contact}', '${tenantId}', '${customer}', 'Martin', 'Jeanne', 'madame', 'jeanne.martin@example.test');
    insert into public.estimate_projects(id, tenant_id, user_id, customer_id, customer_contact_id, name, lot_name)
      values ('${project}', '${tenantId}', '${userId}', '${customer}', '${contact}', 'Centre technique des Rives', 'Réseau incendie');
    insert into public.estimate_versions(id,tenant_id,project_id,version_number,calc_engine_version,status,
      max_section_depth,currency,margin_mode,margin_multiplier,margin_bp,global_coefficient,discount_bp,discount_mode,tax_rate_bp,
      rounding_mode,rounding_step_cents,sale_coefficient_fo,sale_coefficient_mo,gross_ht_cents,discount_applied_cents,
      commercial_rounding_cents,total_ht_cents,total_tax_cents,total_ttc_cents)
    values ('${version}','${tenantId}','${project}',1,3,'draft',3,'EUR','fixed',1,0,1,0,'simple',2000,'none',1,1.3,1.2,0,0,0,0,0,0);
    commit;`);
  const witness = async () => (await querySql(`select jsonb_build_object(
      'status', v.status, 'revision', v.content_revision, 'updated', v.updated_at,
      'documents', (select count(*) from public.estimate_documents d where d.version_id = v.id),
      'emails', (select count(*) from public.estimate_emails e where e.tenant_id = v.tenant_id),
      'approvals', (select count(*) from public.estimate_approvals a where a.version_id = v.id))
    from public.estimate_versions v where v.id = '${version}';`)).at(-1);
  const before = await witness();
  // The affaire's number is given by the database at its creation.
  const reference = (await querySql(`select estimate_reference from public.estimate_projects where id = '${project}';`)).at(-1)?.trim();
  expect(reference).toMatch(/\S/);

  await browser.setViewport({ width: 1280, height: 900 });
  const open = async (path: string) => {
    await app.open(path);
    await waitForHydration(browser);
  };
  const panel = screen.getByTestId("client-mail-panel");
  const subject = panel.getByLabel("Objet", { exact: true });
  const body = panel.getByLabel("Message", { exact: true });
  const prepare = async () => {
    await open(`/dashboard/estimates/${version}`);
    await screen.getByTestId("estimate-detail-more-actions").click();
    await screen.getByTestId("prepare-client-mail").click();
    await expect(subject).toBeVisible();
  };

  // 1. The standard texts: the quote's mail, the interlocutor greeted by her civility, what is missing named.
  await prepare();
  await expect(panel.getByText("À copier dans votre messagerie. Rien n’est envoyé d’ici.")).toBeVisible();
  await expect(panel.getByTestId("client-mail-contact")).toContainText("Jeanne Martin");
  await expect(panel.getByTestId("client-mail-contact")).toContainText("jeanne.martin@example.test");
  await expect(panel.getByLabel("Modèle", { exact: true })).toHaveValue("quote");
  await expect(subject).toHaveValue(`Centre technique des Rives – Devis ${reference} – Réseau incendie`);
  await expect(body).toHaveValue([
    "Bonjour Madame Martin,",
    `Vous trouverez ci-joint notre devis ${reference} pour l’affaire Centre technique des Rives – Réseau incendie.`,
    "Je reste à votre disposition pour toute question ou précision sur cette proposition.",
    "Bien cordialement,",
    "Camille Durand\nChargée d’affaires\n01 23 45 67 89",
  ].join("\n\n"));
  await expect(panel.getByTestId("client-mail-version")).toContainText(`V1 · ${reference}`);
  await expect(panel.getByTestId("client-mail-missing")).toHaveCount(0);
  await expect(panel.getByTestId("client-mail-pdf")).toContainText(`${reference}.pdf`);
  await expect(panel.getByTestId("client-mail-pdf").getByRole("link", "Télécharger", { exact: true })).toBeVisible();
  await app.screenshot("MAIL01-devis");

  // 2. A retouched text is copied as it is, and replaced only after a yes.
  await browser.evaluate(() => {
    const copied: string[] = [];
    (window as unknown as { __mailCopied: string[] }).__mailCopied = copied;
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (text: string) => { copied.push(text); } });
    return true;
  });
  await subject.fill("Centre technique des Rives – notre offre");
  await panel.getByRole("button", "Copier l’objet", { exact: true }).click();
  await panel.getByRole("button", "Copier le message", { exact: true }).click();
  const copied = await browser.evaluate(() => (window as unknown as { __mailCopied: string[] }).__mailCopied);
  expect(copied[0]).toBe("Centre technique des Rives – notre offre");
  expect(copied[1]).toContain("Bonjour Madame Martin,\n\nVous trouverez");
  await panel.getByLabel("Modèle", { exact: true }).selectOption({ value: "preliminary" });
  const question = panel.getByTestId("client-mail-replace");
  await expect(question).toContainText("Remplacer vos modifications ?");
  await question.getByRole("button", "Garder", { exact: true }).click();
  await expect(subject).toHaveValue("Centre technique des Rives – notre offre");
  await panel.getByLabel("Modèle", { exact: true }).selectOption({ value: "preliminary" });
  await question.getByRole("button", "Remplacer", { exact: true }).click();
  await expect(subject).toHaveValue(`Centre technique des Rives – Préchiffrage ${reference} – Réseau incendie`);
  await expect(body).toHaveValue(/Cette estimation est indicative et ne nous engage pas\./);

  // 3. The company's template, written by its admin, with its preview on invented data.
  await open("/dashboard/admin");
  await screen.getByRole("link", /E-mail client/).click();
  await expect(screen.getByRole("heading", "E-mail client", { level: 1 })).toBeVisible();
  await waitForHydration(browser);
  await screen.getByRole("tab", "Devis", { exact: true }).click();
  await screen.getByLabel("Objet", { exact: true }).fill("Société – {affaire}");
  await expect(screen.getByTestId("client-mail-preview-subject")).toHaveText("Société – Centre technique des Rives");
  await screen.getByRole("button", "Enregistrer les modèles", { exact: true }).click();
  await expect(screen.getByText("Modèles enregistrés.")).toBeVisible();
  await app.screenshot("MAIL01-entreprise");

  // 4. The member's own signature in « Mon profil »; the company's subject is followed there.
  await open("/dashboard/profile#mail-client");
  const section = screen.getByRole("region", "Mail client des devis", { exact: true });
  await section.getByRole("tab", "Devis", { exact: true }).click();
  await expect(section.getByLabel("Objet", { exact: true })).toHaveValue("Société – {affaire}");
  await expect(section.getByText("De l’entreprise", { exact: true })).toBeVisible();
  await section.getByLabel("Signature", { exact: true }).fill("Camille D.\n{entreprise}");
  await section.getByRole("button", "Enregistrer les modèles", { exact: true }).click();
  await expect(section.getByText("Modèles enregistrés.")).toBeVisible();

  // 5. The version's mail follows them: company subject, personal signature, standard body.
  await prepare();
  await expect(subject).toHaveValue("Société – Centre technique des Rives");
  await expect(body).toHaveValue(/Bien cordialement,\n\nCamille D\.\nARMY MAIL01 /);
  await expect(panel.getByTestId("client-mail-missing")).toHaveCount(0);

  // 6. Usable on a tablet, without a horizontal scroll.
  await browser.setViewport({ width: 820, height: 1180 });
  await expect(subject).toBeVisible();
  expect(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await app.screenshot("MAIL01-tablette");

  // 7. Nothing was sent, prepared, frozen, approved or changed on the version.
  expect(await witness()).toBe(before);
  const stored = (await querySql(`select jsonb_build_object(
      'company', (select jsonb_build_array(c.preliminary_subject, c.preliminary_body, c.quote_subject, c.quote_body)
        from public.tenant_client_mail_templates c where c.tenant_id = '${tenantId}'),
      'personal', (select jsonb_build_array(p.preliminary_subject, p.preliminary_body, p.quote_subject, p.quote_body, p.signature)
        from public.client_mail_personal_templates p where p.tenant_id = '${tenantId}' and p.user_id = '${userId}'));`)).at(-1);
  expect(JSON.parse(stored ?? "{}")).toEqual({
    company: [null, null, "Société – {affaire}", null],
    personal: [null, null, null, null, "Camille D.\n{entreprise}"],
  });
});
