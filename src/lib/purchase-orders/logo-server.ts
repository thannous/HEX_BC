import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

// One literal path: Next reads it to ship the image with the server.
export const builtInLogo = () => readFile(path.join(process.cwd(), "public", "order-hydro-v1.jpg"));

/** The image of a company's `logo`: the built-in one by its name, else the bytes of its data URL. */
export const companyLogoBytes = async (logo: string) =>
  logo === "hydro-v1" ? builtInLogo() : Buffer.from(logo.slice(logo.indexOf(",") + 1), "base64");
