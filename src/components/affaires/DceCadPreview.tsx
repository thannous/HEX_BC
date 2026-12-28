"use client";

import Image from "next/image";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useCadOriginal } from "@/hooks/useCadOriginal";
import { DCE_IFC_MAX_BYTES } from "@/lib/affaires/dce-preview";
import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES } from "@/lib/affaires/intake";
import type { IfcMesh, IfcModel } from "@/lib/cad/ifc";
import { ifcShownGroups } from "@/lib/cad/ifc-view";
import type { CadDrawing } from "@/lib/cad/model";
import type { CadThumbnail } from "@/lib/cad/summary";
import { cadUsedLayers } from "@/lib/cad/quantities";
import { buildCadScene } from "@/lib/cad/view";
import { IntakeCadCanvas } from "./IntakeCadCanvas";
import { IntakeIfcCanvas } from "./IntakeIfcCanvas";

type Props = { kind: "dwg" | "ifc"; name: string; url: string; size: number };
const toolbar =
  "flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-1 text-xs";
const hint = "shrink-0 border-t border-border bg-surface px-4 py-2 text-xs text-muted-foreground";

function Thumbnail({ image, name }: { image: CadThumbnail; name: string }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(
      new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.type }),
    );
    setSrc(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [image]);
  if (failed) return <p className="m-auto">Miniature illisible.</p>;
  return (
    <div className="relative min-h-0 flex-1">
      {src && (
        <Image
          src={src}
          fill
          alt={"Miniature de " + name}
          unoptimized
          loading="eager"
          className="object-contain"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

function Drawing({ drawing, name }: { drawing: CadDrawing; name: string }) {
  const scene = useMemo(() => buildCadScene(drawing), [drawing]);
  const layers = useMemo(() => cadUsedLayers(drawing), [drawing]);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(() => drawing.layers.map((item) => item.visible));
  const visible = layers.filter((i) => shown[i]).length;
  return (
    <>
      <div className={toolbar}>
        <span>
          Plan DWG - {visible} / {layers.length} calques visibles
        </span>
        <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
          Calques
        </Button>
      </div>
      {open && (
        <fieldset className="max-h-[22dvh] shrink-0 overflow-auto border-b border-border px-4 pb-2 text-sm">
          <legend className="sr-only">Calques du plan</legend>
          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShown(drawing.layers.map(() => true))}
            >
              Tout afficher
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShown(drawing.layers.map(() => false))}
            >
              Tout masquer
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShown(drawing.layers.map((item) => item.visible))}
            >
              Visibilité d&apos;origine
            </Button>
          </div>
          <div className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
            {layers.map((i) => (
              <label key={i} className="flex min-h-8 items-center gap-2 wrap-anywhere">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-primary"
                  checked={shown[i]}
                  onChange={() =>
                    setShown((current) => current.map((value, j) => (j === i ? !value : value)))
                  }
                />
                {drawing.layers[i].name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <IntakeCadCanvas scene={scene} shown={shown} label={"Plan " + name} large />
      <p className={hint}>
        {visible === 0 ? "Tous les calques sont masqués. " : ""}
        {drawing.truncated ? "Dessin partiel. " : ""}Conversion DWG - Les références externes et certains
        objets peuvent manquer.
      </p>
    </>
  );
}

function Model({ model, mesh, name }: { model: IfcModel; mesh: IfcMesh; name: string }) {
  const [level, setLevel] = useState("");
  const [category, setCategory] = useState("");
  const floors = useMemo(
    () => [...new Set(mesh.groups.map((group) => group.storey))].sort((a, b) => a - b),
    [mesh],
  );
  const classes = useMemo(
    () =>
      new Set(
        mesh.groups
          .filter((group) => level === "" || group.storey === Number(level))
          .map((group) => group.cls),
      ),
    [mesh, level],
  );
  const shown = useMemo(
    () =>
      ifcShownGroups(mesh, {
        storey: level === "" ? null : Number(level),
        shown: model.classes.map((_, i) => category === "" || i === Number(category)),
      }),
    [mesh, model, category, level],
  );
  const partial = model.truncated.geometry || model.truncated.elements || model.truncated.apart;
  return (
    <>
      <div className={toolbar}>
        <span>
          {model.schema} - {model.elements.toLocaleString("fr-FR")} éléments
        </span>
        {floors.length > 1 && (
          <NativeSelect
            wrapperClassName="max-w-44"
            size="sm"
            aria-label="Niveau de la maquette"
            value={level}
            onChange={(e) => {
              setLevel(e.target.value);
              setCategory("");
            }}
          >
            <option value="">Tous les niveaux</option>
            {floors.map((i) => (
              <option key={i} value={i}>
                {model.storeys[i]?.name ?? "Sans niveau"}
              </option>
            ))}
          </NativeSelect>
        )}
        {classes.size > 1 && (
          <NativeSelect
            wrapperClassName="max-w-52"
            size="sm"
            aria-label="Classe IFC"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">Toutes les classes</option>
            {model.classes.map(
              (text, i) =>
                classes.has(i) && (
                  <option key={i} value={i}>
                    {text}
                  </option>
                ),
            )}
          </NativeSelect>
        )}
      </div>
      <IntakeIfcCanvas
        mesh={mesh}
        shown={shown}
        label={"Maquette " + name}
        large
        unavailableMessage="Vue 3D indisponible. Activez WebGL dans votre navigateur ou consultez l'original."
      />
      {(partial || model.simplified) && (
        <p className={hint}>
          {partial
            ? "Vue partielle - Certaines formes ne sont pas affichées."
            : "Vue allégée - Les surfaces sont simplifiées pour la consultation."}
        </p>
      )}
    </>
  );
}

function Viewer({ kind, url, name, size }: Props) {
  const { state, retry } = useCadOriginal({
    url,
    fileName: name,
    depositSize: size,
    drawingUrl: kind === "dwg" ? url + "&preview=drawing" : undefined,
  });
  if (state.status === "error")
    return (
      <div className="m-auto space-y-4 p-4 text-center">
        <p role="alert">{state.message}</p>
        <Button type="button" variant="outline" onClick={retry}>
          Réessayer
        </Button>
      </div>
    );
  if (state.status === "idle") return null;
  if (state.status === "loading" && !state.converting) {
    const loading = (state.received ?? 0) < size;
    return (
      <div className="m-auto space-y-2 p-4 text-center">
        <p>
          {kind === "dwg"
            ? "Ouverture du plan…"
            : loading
              ? "Chargement de la maquette…"
              : "Préparation de la vue 3D…"}
        </p>
        <progress
          className="max-w-full"
          max={size}
          value={loading ? state.received : undefined}
          aria-label="Ouverture de la pièce"
        />
      </div>
    );
  }
  if (state.status === "ready") {
    const data = state.original;
    if (data.kind === "drawing" && data.drawing.extents)
      return <Drawing drawing={data.drawing} name={name} />;
    if (data.kind === "ifc")
      return data.model.mesh?.triangles ? (
        <Model name={name} mesh={data.model.mesh} model={data.model} />
      ) : (
        <p className="m-auto p-4" role="status">
          Aucune forme 3D affichable dans cette maquette.
        </p>
      );
  }
  const summary =
    state.status === "loading"
      ? state.summary
      : state.original.kind === "summary"
        ? state.original.summary
        : state.source;
  return (
    <>
      {summary?.thumbnail && <Thumbnail image={summary.thumbnail} name={name} />}
      <div className={summary?.thumbnail ? hint : "m-auto p-4 text-center"}>
        {state.status === "loading" ? (
          <div className="flex items-center justify-center gap-2">
            <progress aria-label="Conversion DWG" className="w-16" /> Préparation du dessin interactif…
          </div>
        ) : (
          <>
            <p role="status">
              {summary?.thumbnail && "Miniature enregistrée dans le DWG. "}
              {state.notice ?? "Aucun tracé affichable."}
            </p>
            {state.retryable && (
              <Button type="button" variant="outline" size="sm" onClick={retry}>
                Réessayer
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}

export default function DceCadPreview(props: Props) {
  const ifc = props.kind === "ifc";
  if (props.size > (ifc ? DCE_IFC_MAX_BYTES : AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES))
    return (
      <p className="m-auto p-4" role="status">
        Cette pièce dépasse {ifc ? 384 : 50} Mio. Téléchargez l&apos;original pour la consulter.
      </p>
    );
  return (
    <div className="document-cad-preview" role="region" aria-label={ifc ? "Aperçu IFC" : "Aperçu DWG"}>
      <Viewer {...props} />
    </div>
  );
}
