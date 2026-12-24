import { expect, it } from "vitest";

import { byNetworkLabel, networkLabel, subNetworkLengths } from "@/components/takeoff/review/vectorViewerLabels";

type Item = Parameters<typeof networkLabel>[0];
const item = (network: string | null, proposed?: true) => ({ geometry: { kind: "network", network, length_m: 4, sub_network: "Nord", ...(proposed && { proposed }) } }) as Item;

// Way it could go wrong: what a card proposes joins the length of its network in the legend, or comes among the networks and
// changes the colour of the next ones, which follow their order.
it("names what a card proposes apart from its network, after every other", () => {
  const items = [item("EF", true), item("EU"), item(null), item("EF")], names = items.map(networkLabel);
  expect(names).toEqual(["EF · proposé par l’IA", "EU", "à revoir", "EF"]);
  expect([...names].sort(byNetworkLabel)).toEqual(["EF", "EU", "à revoir", "EF · proposé par l’IA"]);
  expect(subNetworkLengths(items, "EF")).toBe("Dont Nord 4,00 m");
});
