import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { waitForHydration } from "./hydration-support";
import { armyTest, createEstimateViaWizard, createLineViaApi } from "./fixtures";

const signs = {
  en: "Sign in",
  de: "Anmeldung",
  es: "Iniciar sesión",
  it: "Accesso",
  "pt-BR": "Entrar",
  nl: "Aanmelden",
  pl: "Logowanie",
  ru: "Вход",
  hi: "साइन इन",
  ta: "உள்நுழைவு",
  ms: "Log masuk",
  vi: "Đăng nhập",
  ja: "ログイン",
  ko: "로그인",
  "zh-Hans": "登录",
  fr: "Connexion",
};

test(
  "LANG01 switches all sixteen languages and keeps text entered by the estimator",
  {
    tags: ["critical", "anonymous", "locales"],
    platforms: ["web"],
    timeout: 120_000,
  },
  async ({ app, browser, screen }) => {
    await app.open("/login");
    await waitForHydration(browser);
    await screen.getByLabel("Email", { exact: true }).fill("affaire-fictive@example.test");
    const picker = screen.getByRole("combobox");
    for (const [language, label] of Object.entries(signs)) {
      await picker.selectOption({ value: language });
      await expect(screen.getByRole("heading", label, { exact: true })).toBeVisible();
      await expect.poll(() => browser.evaluate(() => document.documentElement.lang)).toBe(language);
    }
    await picker.selectOption({ value: "de" });
    await expect(screen.getByRole("heading", "Anmeldung", { exact: true })).toBeVisible();
    expect(
      await browser.evaluate(() => document.querySelector<HTMLInputElement>("#email")?.value ?? null),
    ).toBe("affaire-fictive@example.test");
    await app.open("/login");
    await expect(screen.getByRole("heading", "Anmeldung", { exact: true })).toBeVisible();
    await picker.selectOption({ value: "fr" });
    await expect(screen.getByRole("heading", "Connexion", { exact: true })).toBeVisible();
  },
);

armyTest(
  "LANG02 localizes authenticated server controls and preserves the language across pages",
  {
    session: "army",
    tags: ["critical", "locales"],
    timeout: 120_000,
  },
  async ({ app, screen, browser, army }) => {
    const ids = await createEstimateViaWizard(
      { app, screen, browser },
      { projectName: army.projectName, title: "ARMY langues" },
      army,
    );
    const desktop = await browser.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await browser.setViewport({ width: 1440, height: desktop.height });
    await app.open("/dashboard/affaires?q=" + encodeURIComponent(army.projectName));
    await screen.getByRole("button", "Déplier les détails de l’affaire " + army.projectName, { exact: true }).click();
    await expect(screen.getByRole("heading", "Résumé financier", { exact: true })).toBeVisible();
    await browser.setViewport(desktop);
    await app.open("/dashboard/profile");
    await waitForHydration(browser);
    await screen.getByRole("button", /^Compte de /).click();
    const picker = screen.getByLabel("Langue de l’interface", { exact: true });
    await picker.selectOption({ value: "en" });
    await expect(screen.getByRole("heading", "My profile", { exact: true })).toBeVisible();
    const placeholder = () =>
      browser.evaluate(() => document.querySelector<HTMLInputElement>("#profile-name")?.placeholder ?? null);
    await expect.poll(placeholder).toBe("Full name");
    const templateHints = () => browser.evaluate(() =>
      [...document.querySelectorAll("section[aria-labelledby='message-consultation'] p[id$='-count']")].map((p) => p.textContent?.match(/\{[^}]+\}/gu) ?? []));
    await expect.poll(templateHints).toEqual([["{lignes}"], ["{désignation}"]]);
    await browser.keyboard.press("Escape");
    const message = screen.getByRole("textbox", "Message template", { exact: true });
    await message.fill("");
    await screen.getByRole("group", "Insert into the message", { exact: true })
      .getByRole("button", "Insert into the message : Lines", { exact: true }).click();
    await expect(message).toHaveValue("{lignes}");
    const line = await createLineViaApi(browser, ids.versionId, "ARMY tuyau témoin", { quantity: 1, unit_price_ht_cents: 5000 });
    await browser.setViewport({ width: 1440, height: desktop.height });
    await app.open(`/dashboard/estimates/${ids.versionId}/edit?focusItemId=${line.id}`);
    await expect(screen.getByRole("grid", "Estimate lines", { exact: true })).toBeVisible();
    await expect.poll(() => browser.evaluate(() => document.activeElement?.closest("[data-estimate-item-id]")?.getAttribute("data-estimate-item-id") ?? null)).toBe(line.id);
    await app.open(`/dashboard/estimates/${ids.versionId}/print?preset=fo_mo&price_mode=fo_mo_and_total&detail_level=lines`);
    await expect(screen.getByRole("columnheader", "Qty", { exact: true })).toBeVisible();
    await expect(screen.getByRole("columnheader", "Materials excl. tax", { exact: true })).toBeVisible();
    await expect(screen.getByRole("columnheader", "Labour excl. tax", { exact: true })).toBeVisible();
    await browser.setViewport(desktop);
    await app.open(`/dashboard/affaires/${ids.projectId}`);
    await expect(screen.getByRole("link", "Bid submission", { exact: true })).toBeVisible();
    await expect(screen.getByRole("link", "Purchasing", { exact: true })).toBeVisible();
    await app.open(`/dashboard/estimates/${ids.versionId}/diff?compareSearch=ARMY`);
    const search = () =>
      browser.evaluate(() => document.querySelector<HTMLInputElement>("#compareSearch")?.placeholder ?? null);
    await expect.poll(search).toBe("Title or V12");
    await app.open("/dashboard/catalogue");
    await expect(screen.getByRole("heading", "Catalog", { exact: true })).toBeVisible();
    await browser.setViewport({ width: 320, height: 568 });
    await screen.getByRole("button", "Open main menu", { exact: true }).click();
    await screen.getByLabel("Interface language", { exact: true }).selectOption({ value: "es" });
    await expect(screen.getByRole("heading", "Catálogo", { exact: true })).toBeVisible();
    await browser.keyboard.press("Escape");
    const footerIssues = (checkPageWidth: boolean) => browser.evaluate((checkPageWidth) => {
      const footer = [...document.querySelectorAll("footer")].find((item) => item.querySelector('[role="note"]'));
      const controls = footer ? [...footer.querySelectorAll("button")] : [];
      const issues: string[] = [];
      if (controls.length < 2) issues.push("Missing footer controls");
      for (const control of controls) {
        const bounds = control.getBoundingClientRect();
        if (!bounds.width || bounds.left < 0 || bounds.right > innerWidth + 1) issues.push("Offscreen: " + control.textContent);
        const words = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
        for (let word = words.nextNode(); word; word = words.nextNode()) {
          if (!word.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(word);
          if ([...range.getClientRects()].some((rect) => rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1))
            issues.push("Clipped: " + word.textContent);
        }
      }
      if (checkPageWidth && document.documentElement.scrollWidth > innerWidth + 1) {
        const overflowing = [...document.querySelectorAll("main *")].filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && box.right > innerWidth + 1;
        }).slice(0, 6).map((element) => element.tagName + "." + (element.getAttribute("class") ?? ""));
        issues.push("Page width " + document.documentElement.scrollWidth + "/" + innerWidth + " " + overflowing.join(", "));
      }
      return issues;
    }, checkPageWidth);
    await expect.poll(() => footerIssues(true)).toEqual([]);
    await expect(screen.getByRole("heading", "Añadir un artículo", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Abrir el menú principal", { exact: true }).click();
    await screen.getByLabel("Idioma de la interfaz", { exact: true }).selectOption({ value: "ja" });
    await expect.poll(() => browser.evaluate(() => document.documentElement.lang)).toBe("ja");
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("button", "デスクトップエージェント", { exact: true })).toBeVisible();
    const originalSize = await browser.evaluate(() => {
      const root = document.documentElement;
      const before = root.style.fontSize;
      root.style.fontSize = "200%";
      return before;
    });
    try {
      await expect.poll(() => footerIssues(false)).toEqual([]);
    } finally {
      await browser.evaluate((before) => {
        document.documentElement.style.fontSize = before;
        return null;
      }, originalSize);
    }
    await screen.getByRole("button", "メインメニューを開く", { exact: true }).click();
    await screen.getByLabel("表示言語", { exact: true }).selectOption({ value: "es" });
    await expect(screen.getByRole("heading", "Catálogo", { exact: true })).toBeVisible();
    await browser.setViewport(desktop);
    await app.open("/dashboard/estimates/assemblies");
    await screen.getByRole("searchbox").fill(army.runPrefix + "-sin-coincidencias");
    await expect(screen.getByText("No hay unidades de obra disponibles", { exact: true })).toBeVisible();
    await expect(screen.getByText("Cree una unidad de obra para reutilizar un grupo de partidas en sus presupuestos.", { exact: true })).toBeVisible();
    await app.open("/dashboard/catalogue");
    await screen.getByRole("button", /^Cuenta de /).click();
    await screen.getByLabel("Idioma de la interfaz", { exact: true }).selectOption({ value: "fr" });
    await expect(screen.getByRole("heading", "Catalogue", { exact: true })).toBeVisible();
  },
);
