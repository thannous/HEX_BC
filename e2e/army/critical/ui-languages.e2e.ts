import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { waitForHydration } from "./hydration-support";
import { armyTest, createEstimateViaWizard } from "./fixtures";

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
    const footerFits = () => browser.evaluate(() => {
      const footer = [...document.querySelectorAll("footer")].find((item) => item.querySelector('[role="note"]'));
      const controls = footer ? [...footer.querySelectorAll("button")] : [];
      return controls.length >= 2 && controls.every((control) => {
        const bounds = control.getBoundingClientRect();
        return bounds.width > 0 && bounds.left >= 0 && bounds.right <= innerWidth;
      }) && document.documentElement.scrollWidth <= innerWidth;
    });
    await expect.poll(footerFits).toBe(true);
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
