import { useId } from "react";
import style from "./assembly-composition.module.css";
import { HardHat, Layers, Package, Wrench } from "lucide-react";
import { foldWords } from "@/lib/text/fold";
import type { AssemblyCostType } from "./assembly-editor-draft";

// Illustrations de principe. La désignation ne détermine jamais la famille ni le calcul.
function shapeFor(title: string, type: AssemblyCostType) {
  if (type !== "material") return type;
  const label = foldWords(title);
  if (/\b(joints?|rondelles?)\b/.test(label)) return "seal";
  if (/\b(colliers?|supports?|supportage|fixations?)\b/.test(label)) return "clamp";
  if (/\btes?\b/.test(label)) return "tee";
  if (/\breductions?\b/.test(label)) return "reducer";
  if (/\bcoudes?\b/.test(label)) return "elbow";
  if (/\b(raccords?|unions?|manchons?|mamelons?)\b/.test(label)) return "union";
  if (/\b(vannes?|robinets?|robinetterie)\b/.test(label))
    return /\b(volant|opercule)\b/.test(label) ? "gate" : "valve";
  if (/\b(tubes?|tuyaux?|tuyauterie|conduites?)\b/.test(label)) return "pipe";
  return "other";
}

export function AssemblyIllustration({
  title,
  type,
  className,
}: {
  title: string;
  type: AssemblyCostType;
  className: string;
}) {
  const prefix = useId();
  const shape = shapeFor(title, type);
  const paint = (name: string) => "url(#" + prefix + name + ")";
  if (shape === "labor" || shape === "equipment" || shape === "subcontract" || shape === "other") {
    const Icon =
      shape === "labor" ? HardHat : shape === "subcontract" ? Layers : shape === "equipment" ? Wrench : Package;
    return <Icon className={className + " p-1 text-muted-foreground"} strokeWidth={1.3} aria-hidden="true" />;
  }
  const cyl = (x: number, w: number, r: number, color = "steel", cy = 59) => (
    <g>
      <path
        fill={paint(color)}
        d={
          "M" + x + " " + (cy - r) + "a" + r * 0.34 + " " + r + " 0 0 0 0 " + r * 2 + "h" + w + "v-" + r * 2 + "Z"
        }
      />
      <ellipse cx={x + w} cy={cy} rx={r * 0.34} ry={r} fill={paint(color)} />
    </g>
  );
  const bore = (x: number, r: number) => (
    <g>
      <ellipse cx={x} cy="59" rx={r * 0.34} ry={r} fill="var(--steel-dark)" />
      <ellipse cx={x + 1} cy="59" rx={r * 0.27} ry={r * 0.9} fill="var(--slate-800)" />
    </g>
  );
  const nut = (x: number, w: number, r: number, col = "alloy", cy = 59) => (
    <g transform={"translate(0 " + (cy - 59) + ")"}>
      {cyl(x, w, r, col)}
      <path
        d={
          "M" +
          x +
          " " +
          (59 - r) +
          "l-4 " +
          r * 0.58 +
          "v" +
          r * 0.82 +
          "l4 " +
          r * 0.6 +
          "h" +
          w +
          "l-4 -" +
          r * 0.6 +
          "v-" +
          r * 0.82 +
          "l4 -" +
          r * 0.58 +
          "Z"
        }
        strokeWidth=".7"
        fill={paint(col)}
      />
      <path
        d={"M" + (x - 4) + " " + (59 - 0.42 * r) + "h" + w + "m0 " + 0.82 * r + "h-" + w}
        strokeOpacity=".7"
        strokeWidth=".8"
      />
    </g>
  );
  let content;
  if (shape === "gate" || shape === "valve")
    content = (
      <>
        {cyl(27, 72, 16, "alloy")}
        {nut(14, 22, 18)}
        {cyl(34, 8, 17, "brass")}
        {cyl(41, 32, 20, "alloy")}
        <ellipse cx="57" cy="59" rx="19" ry="20" fill={paint("bulb")} />
        {cyl(72, 7, 18, "brass")}
        {nut(81, 18, 18)}
        {bore(99, 13)}
        <path fill="var(--brass-light)" d="M47 42v-9h19v9q-10 5-19 0Z" />
        {nut(49, 16, 5, "brass", 32)}
        <path fill={paint("steel")} d="M53 29V17h8v12z" />
        {shape === "gate" ? (
          <g>
            <ellipse cx="57" cy="13" rx="32" ry="8" stroke="var(--brand-blue)" strokeWidth="5" fill="none" />
            <path d="M33 8l47 10M33 18L80 8" stroke="var(--brand-blue)" strokeWidth="3" />
            {cyl(52, 10, 5, "brass", 14)}
          </g>
        ) : (
          <g>
            <path d="M48 22v-6h20l10-7h39q4 0 4 4v5H80l-11 5Z" fill={paint("steel")} />
            <path d="M74 11l5-4h39q6 0 6 6t-5 5H74Z" fill={paint("blue")} stroke="var(--brand-blue-dark)" />
            <path d="M80 10h39" stroke="var(--brand-accent-light)" strokeWidth="1.1" />
            {nut(52, 10, 4, "steel", 16)}
          </g>
        )}
        <path d="M49 59h14m-5-4 5 4-5 4" stroke="var(--brass-dark)" strokeWidth="1.65" fill="none" />
        <path d="M50 52q6 -5 13 0" fill="none" stroke="var(--brass-bright)" strokeWidth="1.4" />
      </>
    );
  else if (shape === "pipe")
    content = (
      <g transform="rotate(-12 60 59)">
        {cyl(10, 101, 17)}
        {bore(111, 13)}
        <path d="M17 51h80" stroke="var(--paper)" opacity=".65" />
      </g>
    );
  else if (shape === "tee")
    content = (
      <>
        <g transform="rotate(-90 62 59)">
          {cyl(62, 32, 16)}
          {cyl(92, 8, 19)}
        </g>
        {cyl(18, 88, 16)}
        {cyl(16, 8, 19)}
        {cyl(91, 8, 19)}
        {bore(106, 13)}
      </>
    );
  else if (shape === "reducer")
    content = (
      <>
        <path d="M18 36H48L82 48H107V70H82L48 82H18Z" fill={paint("steel")} />
        {cyl(17, 8, 24)}
        {bore(107, 10)}
      </>
    );
  else if (shape === "union")
    content = (
      <>
        {cyl(24, 72, 16, "steel")}
        {[26, 30, 34, 38, 77, 81, 85, 89, 93].map((x) => (
          <path key={x} d={"M" + x + " 43q-7 14 -1 32"} strokeWidth="1" opacity=".6" fill="none" />
        ))}
        {nut(42, 13, 20, "steel")}
        {nut(56, 18, 23)}
        {bore(96, 12)}
      </>
    );
  else if (shape === "clamp")
    content = (
      <>
        <path d="M58 77h8v12h-8z" fill="var(--steel)" />
        <circle cx="62" cy="53" r="25" fill="none" stroke="var(--slate-700)" strokeWidth="10" />
        <circle cx="62" cy="53" r="28" fill="none" stroke={paint("steel")} strokeWidth="6" />
        {cyl(27, 12, 4)}
        {cyl(86, 12, 4)}
      </>
    );
  else if (shape === "elbow")
    content = (
      <>
        <path d="M35 21v19q0 26 26 26h25" stroke="var(--steel-dark)" strokeWidth="34" fill="none" />
        <path d="M35 21v19q0 26 26 26h25" stroke={paint("steel")} strokeWidth="32" fill="none" />
        {cyl(75, 16, 18, "steel", 66)}
        <ellipse fill="var(--slate-800)" cx="91" cy="66" rx="5" ry="14" />
      </>
    );
  else
    content = (
      <>
        {[52, 69].map((cx) => (
          <g key={cx}>
            <ellipse cx={cx} cy="56" rx="14" ry="27" stroke={paint("dark")} strokeWidth="8" fill="none" />
            <ellipse cx={cx + 3} cy="56" rx="14" ry="27" stroke="var(--steel)" strokeWidth="2" fill="none" />
          </g>
        ))}
      </>
    );

  return (
    <svg aria-hidden="true" className={className + " " + style.material} viewBox="0 0 130 100">
      <defs>
        {(
          [
            ["steel", ["steel", "paper", "steel-light", "steel", "steel-dark", "steel-light"]],
            ["alloy", ["brass", "brass-bright", "brass-light", "brass", "brass-dark", "brass-light"]],
            ["brass", ["brass-light", "brass-bright", "brass-light", "brass-dark", "brass", "brass-light"]],
            ["blue", ["brand-blue-light", "brand-accent-light", "brand-blue-light", "brand-blue-dark", "brand-blue", "brand-accent-light"]],
            ["dark", ["slate-500", "steel", "slate-600", "slate-800", "slate-700", "slate-500"]],
          ] as const
        ).map(([id, colors]) => (
          <linearGradient id={prefix + id} x1="0%" y1="0%" x2="0%" y2="100%" key={id}>
            {colors.map((c, i) => (
              <stop key={i} offset={["0%", "15%", "39%", "68%", "89%", "100%"][i]} stopColor={`var(--${c})`} />
            ))}
          </linearGradient>
        ))}
        <radialGradient id={prefix + "bulb"} cx="30%" cy="20%" r="80%">
          <stop stopColor="var(--brass-bright)" />
          <stop offset=".3" stopColor="var(--brass-light)" />
          <stop offset=".8" stopColor="var(--brass)" />
          <stop offset="1" stopColor="var(--brass-dark)" />
        </radialGradient>
      </defs>
      <g stroke="var(--slate-600)" strokeWidth="1.1" strokeLinejoin="round">
        {content}
      </g>
    </svg>
  );
}
