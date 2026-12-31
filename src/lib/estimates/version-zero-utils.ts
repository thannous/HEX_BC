export type VersionZeroLineOrigin = "model" | "brief";

export function readVersionZeroLineOrigin(value: unknown): VersionZeroLineOrigin | null {
  return value === "model" || value === "brief" ? value : null;
}
