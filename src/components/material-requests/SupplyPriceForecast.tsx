"use client";

import Link from "next/link";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import type { SupplyForecast } from "@/lib/material-requests/supply-cost-contracts";
import { formatEUR } from "@/lib/money";

import { formatQuantity } from "./format";

const PAGE_SIZE = 25;

export function SupplyPriceForecast({
  forecast,
}: Readonly<{ forecast?: SupplyForecast | null }>) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const rows = forecast?.rows ?? [];
  return (
    <div className="space-y-4 border-t border-border pt-4">
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        Surcoûts prévisibles par article
      </Button>
      <div id={panelId} hidden={!open}>
        {open && forecast?.order_scope === "own" && (
          <p className="mb-2 text-sm text-muted-foreground">
            Cette estimation déduit uniquement vos bons de commande. Un
            administrateur peut consulter le reste à acheter sur tous les bons
            de l’affaire.
          </p>
        )}
        {open &&
          (!forecast?.available ? (
            <p className="text-sm text-muted-foreground">
              Le détail par article est indisponible pour cette affaire.
            </p>
          ) : rows.length === 0 ? (
            <p className="text-sm">
              Aucun surcoût prévisible sur les quantités restant à acheter.
            </p>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Le reste à acheter déduit les quantités figurant déjà sur un bon
                en cours, confirmé ou reçu. Le surcoût compare le prix d’achat
                HT du devis, avant coefficients, au coût de l’offre pour ce
                reste, conditionnement compris.
              </p>
              <div className="overflow-x-auto">
                <table className="sheet-table w-full text-left text-sm">
                  <caption className="sr-only">
                    Surcoûts prévisibles par article
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Article du devis</th>
                      <th scope="col">Reste à acheter</th>
                      <th scope="col">Prix d’achat du devis HT</th>
                      <th scope="col">Offre fournisseur HT</th>
                      <th scope="col">Surcoût prévisible HT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, limit).map((row) => (
                      <tr key={row.item_id}>
                        <th scope="row">{row.title}</th>
                        <td>
                          {row.remaining === null
                            ? "—"
                            : `${formatQuantity(row.remaining)} ${row.unit ?? ""}`}
                        </td>
                        <td>
                          {row.base_cents === null
                            ? "—"
                            : `${formatEUR(row.base_cents)} / ${row.unit ?? "?"}`}
                        </td>
                        <td>
                          {row.price_cents === null ? (
                            "—"
                          ) : (
                            <>
                              <span>
                                {formatQuantity(row.purchase_qty)} ×{" "}
                                {formatEUR(row.price_cents)} /{" "}
                                {row.purchase_unit}
                              </span>
                              <span className="block text-xs">
                                {row.supplier} {row.reference}
                              </span>
                              {row.product_id && (
                                <Link
                                  className="text-primary underline"
                                  prefetch={false}
                                  href={`/dashboard/prices?product_id=${row.product_id}`}
                                >
                                  Voir les tarifs de l’article
                                </Link>
                              )}
                            </>
                          )}
                        </td>
                        <td>
                          {row.reason ? (
                            <>
                              <strong>À vérifier</strong>
                              <span className="block text-xs">
                                {row.reason}
                              </span>
                            </>
                          ) : (
                            row.overrun_cents !== null && (
                              <strong>{formatEUR(row.overrun_cents)}</strong>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > limit && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLimit(limit + PAGE_SIZE)}
                >
                  Afficher les articles suivants ({limit} sur {rows.length})
                </Button>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
