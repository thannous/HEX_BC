// Approximate seconds for the slowest files on runs 48928989551 and 48933951822.
// The inventory always comes from disk. A renamed or new file gets the default weight.
const seconds = new Map<string, number>([
  ["takeoff-item-send-race", 26], ["takeoff-vertical-registers", 24], ["complete-estimate-receipts", 10],
  ["takeoff-item-send", 9], ["estimate-large-v3-scale", 9], ["workbook-import-review", 8],
  ["takeoff-send-grouped-lines-and-parts", 6], ["decisions-durable-budget-purge-race", 5],
  ["takeoff-dpgf-accumulation", 5], ["takeoff-plan-dispatcher-race", 4], ["takeoff-page-once", 4],
  ["takeoff-partial-send-race", 3], ["estimate-large-v3-freeze", 4], ["estimate-offer-contract-v2", 4],
  ["estimate-template-from-version-access", 3], ["takeoff-failure-diagnostic-lock-race", 3],
  ["takeoff-send-lock-order", 3], ["takeoff-send-outcome", 3],
]);

// Checking a free port and starting the stack are separate operations. Give
// siblings disjoint candidates even when they all probe before any binds.
export function reservedSiblingPorts(group: number) {
  if (![0, 1, 2].includes(group)) throw new Error("Invalid pgTAP group");
  const reserved = new Set<number>();
  for (let port = 1024; port <= 65535; port++) if (port % 3 !== group) reserved.add(port);
  return reserved;
}

export function pgTapGroups(files: readonly string[]) {
  if (new Set(files).size !== files.length || files.length < 3) throw new Error("Invalid pgTAP inventory");
  const groups = Array.from({ length: 3 }, () => ({ files: [] as string[], load: 0 }));
  const weight = (file: string) => seconds.get(file.replace(/\.test\.sql$/u, "")) ?? 0.4;
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b, "en"))) {
    const target = groups.reduce((a, b) => a.load <= b.load ? a : b);
    target.files.push(file);
    target.load += weight(file);
  }
  return groups.map(group => group.files.sort());
}
