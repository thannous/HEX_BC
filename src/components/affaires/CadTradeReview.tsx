"use client";

import { useMemo, useState } from "react";
import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { DoorScheduleReview } from "@/components/takeoff/review/DoorScheduleReview";
import { downloadBlob } from "@/lib/browser-download";
import { drawingDoorOpenings } from "@/lib/cad/door-openings";
import type { CadDrawing } from "@/lib/cad/model";
import { checkHatchedWalls, drawingHatches, WALL_TYPES, type WallType } from "@/lib/cad/wall-checks";
import { formatDecimal } from "@/lib/format/fr";
import { userErrorMessage } from "@/lib/http/user-error-message";

export function CadTradeReview({
  drawing,
  shown,
  metres,
  name,
}: {
  drawing: CadDrawing;
  shown: boolean[];
  metres: number | null;
  name: string;
}) {
  const { text } = useUiLanguage();
  const [open, setOpen] = useState(false),
    [doors, setDoors] = useState(false),
    [classes, setClasses] = useState<Record<string, WallType>>({});
  const result = useMemo(() => {
    if (!open || !metres) return null;
    try {
      const hatches = drawingHatches(drawing, shown, metres);
      return { hatches, rows: checkHatchedWalls(hatches, classes), error: "" };
    } catch (e) {
      return { rows: [], hatches: [], error: userErrorMessage(e, "Lecture impossible.") };
    }
  }, [open, drawing, shown, metres, classes]);
  const openings = useMemo(() => doors ? drawingDoorOpenings(drawing, shown) : [], [doors, drawing, shown]);
  return (
    <>
      <Disclosure label="Contrôler les murs et les cloisons" open={open} onOpenChange={setOpen}>
        {!metres ? (
          <p>Précisez l&apos;unité du dessin.</p>
        ) : (
          result && (
            <>
              {result.error ? (
                <p role="alert">{result.error}</p>
              ) : (
                <>
                  <p>
                    Associez les hachures à la légende. Les recouvrements des axes par les ouvrages classés
                    sont déduits une seule fois.
                  </p>
                  {[...new Map(result.hatches.filter((h) => !h.swatch).map((h) => [h.key, h])).values()].map(
                    (h) => (
                      <label key={h.key}>
                        {h.label}
                        <NativeSelect
                          size="sm"
                          value={classes[h.key] ?? h.guess}
                          onChange={(e) => setClasses({ ...classes, [h.key]: e.target.value as WallType })}
                        >
                          {WALL_TYPES.map((t) => (
                            <option key={t} value={t}>{text(t)}</option>
                          ))}
                        </NativeSelect>
                      </label>
                    ),
                  )}
                  {!result.hatches.length && <p>Aucune hachure sur les calques affichés.</p>}
                  <ul>
                    {result.rows.map((r) => (
                      <li key={r.id}>
                        {r.label} -{" "}
                        {r.measurement
                          ? <UiText value="{gross} m bruts − {deduction} m = {net} m nets"
                              values={{ gross: formatDecimal(r.measurement.gross, 2), deduction: formatDecimal(r.measurement.deduction, 2), net: formatDecimal(r.measurement.net, 2) }} />
                          : "Axe à vérifier"}
                      </li>
                    ))}
                  </ul>
                  {result.rows.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        downloadBlob(
                          new Blob(
                            [
                              JSON.stringify(
                                {
                                  format: "mergeone-metre",
                                  version: 1,
                                  kind: "cloisons",
                                  source: { name },
                                  data: result.rows,
                                },
                                null,
                                2,
                              ),
                            ],
                            { type: "application/json" },
                          ),
                          "cloisons.mergeone.json",
                        )
                      }
                    >
                      Exporter le contrôle des murs
                    </Button>
                  )}
                </>
              )}
            </>
          )
        )}
      </Disclosure>
      <Disclosure label="Portes et quincaillerie" open={doors} onOpenChange={setDoors}>
        {doors && (
          <DoorScheduleReview
            key={openings.map((o) => o.source).join(",")}
            marks={openings.map((o) => o.tag)}
            references={openings.map((o) => o.source)}
            source={name}
          />
        )}
      </Disclosure>
    </>
  );
}
