import React, { useState } from "react";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Polygon,
  Polyline,
  RadialGradient,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";

import { fonts } from "../theme";
import { scale } from "./glass-ui";

/**
 * Premium SVG visuals for the Reports screen (UI only, no data logic).
 *  - ReportKpiIcon    : realistic isometric 3D prop per Bill Overview KPI (data-driven where it can be)
 *  - KpiMeter           : slim progress meter for each KPI card
 *  - ConsumptionChart : smoothed battery/grid trend lines with a subtle area fill
 *  - PowerMixVisual   : Sankey-style flow  Battery / Grid  ->  Load, plus split bar
 * Palette matches the rest of the app: battery = orange, grid = blue.
 */

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

let uidCounter = 0;
/** Stable per-instance id so gradient ids never clash between instances. */
const useUid = () => useState(() => `rv${++uidCounter}`)[0];

const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

const BATTERY = "#F97316";
const BATTERY_SOFT = "#FDBA74";
const GRID = "#3B82F6";
const GRID_SOFT = "#93C5FD";
const VIOLET = "#8B5CF6";
const WHITE = "#FFFFFF";

function parseHex(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function mix(a: string, b: string, t: number): string {
  const pa = parseHex(a);
  const pb = parseHex(b);
  const to = (i: number) =>
    Math.round(pa[i] + (pb[i] - pa[i]) * clamp01(t))
      .toString(16)
      .padStart(2, "0");
  return `#${to(0)}${to(1)}${to(2)}`;
}

/** Rounded rect path with independent corner radii (clamped so it never self-intersects). */
function roundedRect(
  x: number,
  y: number,
  w: number,
  h: number,
  tl: number,
  tr: number,
  br: number,
  bl: number,
) {
  const cap = Math.min(w / 2, h / 2);
  const [a, b, c, d] = [tl, tr, br, bl].map((r) => Math.max(0, Math.min(r, cap)));
  return [
    `M${x + a} ${y}`,
    `H${x + w - b}`,
    b ? `A${b} ${b} 0 0 1 ${x + w} ${y + b}` : "",
    `V${y + h - c}`,
    c ? `A${c} ${c} 0 0 1 ${x + w - c} ${y + h}` : "",
    `H${x + d}`,
    d ? `A${d} ${d} 0 0 1 ${x} ${y + h - d}` : "",
    `V${y + a}`,
    a ? `A${a} ${a} 0 0 1 ${x + a} ${y}` : "",
    "Z",
  ].join(" ");
}

function star(cx: number, cy: number, r: number) {
  return `M${cx} ${cy - r} Q${cx} ${cy} ${cx + r} ${cy} Q${cx} ${cy} ${cx} ${cy + r} Q${cx} ${cy} ${cx - r} ${cy} Q${cx} ${cy} ${cx} ${cy - r} Z`;
}

/* ------------------------------------------------------------------ */
/* glyphs (drawn in a 38x38 box, white, reused by icons + flow nodes)  */
/* ------------------------------------------------------------------ */

function Placed({
  cx,
  cy,
  s,
  children,
}: {
  cx: number;
  cy: number;
  s: number;
  children: React.ReactNode;
}) {
  return <G transform={`translate(${cx} ${cy}) scale(${s}) translate(-19 -19)`}>{children}</G>;
}

function BatteryGlyph({ level = 0.5 }: { level?: number }) {
  const l = clamp01(level);
  const fillW = l > 0 ? Math.max(1.6, 12.6 * l) : 0;
  return (
    <>
      <Rect x={9.5} y={13} width={17} height={12} rx={3.2} fill="none" stroke={WHITE} strokeWidth={1.8} />
      <Rect x={27.4} y={16.5} width={2.4} height={5} rx={1.1} fill={WHITE} />
      {fillW > 0 ? <Rect x={11.7} y={15.2} width={fillW} height={7.6} rx={1.7} fill={WHITE} /> : null}
    </>
  );
}

function PylonGlyph() {
  return (
    <>
      <Path d="M4.5 18 L12.5 14.5 M33.5 18 L25.5 14.5" stroke={WHITE} strokeOpacity={0.5} strokeWidth={1.2} strokeLinecap="round" />
      <Path
        d="M19 7.5 L14 30.5 M19 7.5 L24 30.5 M12.5 14.5 H25.5 M14.7 21.5 H23.3 M16.1 14.5 L22.7 21.5 M21.9 14.5 L15.3 21.5 M14.7 21.5 L23.3 30 M23.3 21.5 L14.7 30"
        stroke={WHITE}
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <Circle cx={12.5} cy={14.5} r={1.5} fill={WHITE} />
      <Circle cx={25.5} cy={14.5} r={1.5} fill={WHITE} />
    </>
  );
}

function HomeGlyph() {
  return (
    <>
      <Path d="M8 19.5 L19 9.5 L30 19.5" stroke={WHITE} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <Path d="M11.8 17.5 V29 H26.2 V17.5" stroke={WHITE} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <Rect x={16.7} y={22} width={4.6} height={7} rx={1.2} fill={WHITE} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* KPI icon tiles, backdrop and meter                                  */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* KPI 3D objects: small isometric props, lit + shaded, one per KPI     */
/* ------------------------------------------------------------------ */

export type KpiKind = "consumption" | "offset" | "grid" | "bill" | "saved" | "baseline";

export const KPI_TONES: Record<KpiKind, { from: string; to: string }> = {
  consumption: { from: "#A78BFA", to: "#6D28D9" },
  offset: { from: BATTERY_SOFT, to: "#EA580C" },
  grid: { from: GRID_SOFT, to: "#2563EB" },
  bill: { from: "#A5B4FC", to: "#4338CA" },
  saved: { from: "#86EFAC", to: "#15803D" },
  baseline: { from: "#CBD5E1", to: "#475569" },
};

const IC_S = 11;
const IC_W = 64;
const IC_H = 60;
const ip = (x: number, y: number, z = 0): Pt => [
  32 + (x - y) * 0.866 * IC_S,
  34 + (x + y) * 0.5 * IC_S - z * IC_S,
];
const ipts = (a: Pt[]) => a.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(" ");
const faceRect = (x0: number, yPl: number, z0: number, u0: number, v0: number, u1: number, v1: number) =>
  ipts([ip(x0 + u0, yPl, z0 + v0), ip(x0 + u1, yPl, z0 + v0), ip(x0 + u1, yPl, z0 + v1), ip(x0 + u0, yPl, z0 + v1)]);

function ellipsePts(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 6));
  const out: string[] = [];
  for (let i = 0; i <= n; i += 1) {
    const t = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push(`${(cx + rx * Math.cos(t)).toFixed(1)} ${(cy + ry * Math.sin(t)).toFixed(1)}`);
  }
  return `M${out.join(" L")}`;
}

function IsoBox({
  id,
  x,
  y,
  z,
  w,
  d,
  h,
  color,
}: {
  id: string;
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  color: string;
}) {
  const L = [ip(x, y + d, z), ip(x + w, y + d, z), ip(x + w, y + d, z + h), ip(x, y + d, z + h)];
  const R = [ip(x + w, y + d, z), ip(x + w, y, z), ip(x + w, y, z + h), ip(x + w, y + d, z + h)];
  const T = [ip(x, y, z + h), ip(x + w, y, z + h), ip(x + w, y + d, z + h), ip(x, y + d, z + h)];
  return (
    <G>
      <Polygon points={ipts(L)} fill={mix(color, "#000000", 0.06)} />
      <Polygon points={ipts(L)} fill={`url(#${id}-side)`} />
      <Polygon points={ipts(R)} fill={mix(color, "#000000", 0.38)} />
      <Polygon points={ipts(T)} fill={mix(color, "#FFFFFF", 0.24)} />
      <Polygon points={ipts(T)} fill={`url(#${id}-sheen)`} />
      <Polyline points={ipts([T[1], T[2], T[3]])} stroke={WHITE} strokeOpacity={0.5} strokeWidth={0.5} fill="none" />
    </G>
  );
}

function IsoCyl({
  id,
  name,
  x,
  y,
  z,
  r,
  h,
  color,
  topColor,
}: {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  color: string;
  topColor?: string;
}) {
  const [cx, by] = ip(x, y, z);
  const rx = 1.2247 * r * IC_S;
  const ry = 0.7071 * r * IC_S;
  const ty = by - h * IC_S;
  const gid = `${id}-${name}`;
  return (
    <G>
      <Defs>
        <LinearGradient id={gid} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={mix(color, "#000000", 0.42)} />
          <Stop offset="0.3" stopColor={mix(color, "#FFFFFF", 0.3)} />
          <Stop offset="0.55" stopColor={color} />
          <Stop offset="1" stopColor={mix(color, "#000000", 0.5)} />
        </LinearGradient>
      </Defs>
      <Path d={`M${cx - rx} ${ty} L${cx - rx} ${by} A${rx} ${ry} 0 0 0 ${cx + rx} ${by} L${cx + rx} ${ty} Z`} fill={`url(#${gid})`} />
      <Ellipse cx={cx} cy={ty} rx={rx} ry={ry} fill={topColor ?? mix(color, "#FFFFFF", 0.34)} />
      <Ellipse cx={cx} cy={ty} rx={rx} ry={ry} fill={`url(#${id}-sheen)`} />
      <Ellipse cx={cx} cy={ty} rx={rx} ry={ry} fill="none" stroke={WHITE} strokeOpacity={0.4} strokeWidth={0.5} />
    </G>
  );
}

/**
 * Realistic isometric prop per KPI. `level` (0..1) fills the battery for "offset";
 * `share` (0..1) is the battery share of the ring on the "consumption" core.
 */
export function ReportKpiIcon({
  kind,
  level = 0,
  share,
  size = 38,
}: {
  kind: KpiKind;
  level?: number;
  share?: number;
  size?: number;
}) {
  const id = useUid();
  const tone = KPI_TONES[kind];
  const padColor = mix(tone.from, "#94A3B8", 0.55);
  const [bx0, by0] = ip(1, 1, 0.12);

  let body: React.ReactNode = null;

  if (kind === "consumption") {
    const r = 0.72;
    const h = 1.25;
    const rx = 1.2247 * r * IC_S;
    const ry = 0.7071 * r * IC_S;
    const ty = by0 - h * IC_S;
    const s = share === undefined ? undefined : clamp01(share);
    body = (
      <G>
        <IsoCyl id={id} name="core" x={1} y={1} z={0.12} r={r} h={h} color="#7C5CE0" />
        <Path d={ellipsePts(bx0, ty, rx * 0.72, ry * 0.72, 0, 360)} stroke={WHITE} strokeOpacity={0.28} strokeWidth={2.4} fill="none" />
        {s === undefined ? (
          <Path d={ellipsePts(bx0, ty, rx * 0.72, ry * 0.72, 0, 360)} stroke="#DDD6FE" strokeWidth={2.4} fill="none" />
        ) : (
          <>
            {s > 0 ? (
              <Path d={ellipsePts(bx0, ty, rx * 0.72, ry * 0.72, -90, -90 + 360 * s)} stroke={BATTERY_SOFT} strokeWidth={2.6} strokeLinecap="round" fill="none" />
            ) : null}
            {s < 1 ? (
              <Path d={ellipsePts(bx0, ty, rx * 0.72, ry * 0.72, -90 + 360 * s, 270)} stroke="#BFDBFE" strokeWidth={2.6} strokeLinecap="round" fill="none" />
            ) : null}
          </>
        )}
        <Circle cx={bx0} cy={ty - 10} r={9.5} fill={`url(#${id}-glow)`} />
        <G transform={`translate(${bx0} ${ty - 10}) scale(0.55) translate(-19 -19)`}>
          <Path d="M21.5 7 L11.5 21 H18 L16.5 31 L26.5 17 H20 Z" fill={WHITE} stroke="#FDE68A" strokeWidth={1.4} strokeLinejoin="round" />
        </G>
      </G>
    );
  } else if (kind === "offset") {
    const l = clamp01(level);
    const lit = l > 0 ? Math.max(1, Math.round(l * 5)) : 0;
    const x0 = 0.45;
    const y0 = 0.6;
    const w = 1.1;
    const d = 0.8;
    const h = 1.7;
    const yPl = y0 + d;
    const capC = ip(x0 + w / 2, y0 + d / 2, 0.12 + h);
    body = (
      <G>
        <IsoBox id={id} x={x0} y={y0} z={0.12} w={w} d={d} h={h} color="#3B4556" />
        {[0, 1, 2, 3, 4].map((i) => {
          const v0 = 0.18 + i * 0.3;
          return (
            <G key={i}>
              <Polygon points={faceRect(x0, yPl, 0.12, 0.14, v0, w - 0.14, v0 + 0.22)} fill={i < lit ? `url(#${id}-seg)` : "rgba(255,255,255,0.12)"} />
              {i < lit ? (
                <Polygon points={faceRect(x0, yPl, 0.12, 0.14, v0 + 0.14, w - 0.14, v0 + 0.22)} fill={WHITE} fillOpacity={0.28} />
              ) : null}
            </G>
          );
        })}
        <IsoCyl id={id} name="cap" x={x0 + w / 2} y={y0 + d / 2} z={0.12 + h} r={0.2} h={0.16} color="#CBD5E1" />
        <Circle cx={capC[0]} cy={capC[1] - 4} r={6} fill={`url(#${id}-glow)`} opacity={lit > 0 ? 0.7 : 0} />
      </G>
    );
  } else if (kind === "grid") {
    const [px, py] = ip(1, 1, 0.12);
    const ph = 33;
    const lp = (half: number, f: number): Pt => [px + half, py - ph * f];
    const lh = (f: number) => 9 - 6.5 * f;
    const segs = [
      [lp(-lh(0), 0), lp(-lh(1), 1)],
      [lp(lh(0), 0), lp(lh(1), 1)],
      [lp(-lh(0.5), 0.5), lp(lh(0.5), 0.5)],
      [lp(-lh(0), 0), lp(lh(0.5), 0.5)],
      [lp(lh(0), 0), lp(-lh(0.5), 0.5)],
      [lp(-lh(0.5), 0.5), lp(lh(0.8), 0.8)],
      [lp(lh(0.5), 0.5), lp(-lh(0.8), 0.8)],
      [lp(-15, 0.8), lp(15, 0.8)],
      [lp(-11, 0.5), lp(11, 0.5)],
    ];
    const seg = (a: Pt, b: Pt, o = 0) => `M${(a[0] + o).toFixed(1)} ${(a[1] + o).toFixed(1)} L${(b[0] + o).toFixed(1)} ${(b[1] + o).toFixed(1)}`;
    const tips: Pt[] = [lp(-15, 0.8), lp(15, 0.8)];
    body = (
      <G>
        <Path d={`M2 ${tips[0][1] + 5} Q${(2 + tips[0][0]) / 2} ${tips[0][1] + 11} ${tips[0][0]} ${tips[0][1]}`} stroke={GRID_SOFT} strokeOpacity={0.85} strokeWidth={1} fill="none" />
        <Path d={`M62 ${tips[1][1] + 5} Q${(62 + tips[1][0]) / 2} ${tips[1][1] + 11} ${tips[1][0]} ${tips[1][1]}`} stroke={GRID_SOFT} strokeOpacity={0.85} strokeWidth={1} fill="none" />
        {segs.map((s, i) => (
          <Path key={`s${i}`} d={seg(s[0], s[1], 0.9)} stroke="#334155" strokeWidth={i < 2 ? 2.8 : 1.7} strokeLinecap="round" fill="none" />
        ))}
        {segs.map((s, i) => (
          <Path key={`m${i}`} d={seg(s[0], s[1])} stroke="#E2E8F0" strokeWidth={i < 2 ? 1.9 : 1.1} strokeLinecap="round" fill="none" />
        ))}
        {tips.map((t, i) => (
          <G key={i}>
            <Circle cx={t[0]} cy={t[1] + 2.4} r={4.2} fill={`url(#${id}-glow)`} />
            <Circle cx={t[0]} cy={t[1] + 2.4} r={1.7} fill={GRID_SOFT} stroke={WHITE} strokeWidth={0.5} />
          </G>
        ))}
        <Circle cx={px} cy={py - ph - 1} r={1.6} fill="#E2E8F0" />
      </G>
    );
  } else if (kind === "bill") {
    const x0 = 0.35;
    const y0 = 0.7;
    const w = 1.4;
    const d = 0.18;
    const yPl = y0 + d;
    body = (
      <G>
        <IsoBox id={id} x={x0} y={y0} z={0.12} w={w} d={d} h={2.0} color="#E8EDFA" />
        <Polygon points={faceRect(x0, yPl, 0.12, 0.1, 1.5, w - 0.1, 1.85)} fill={`url(#${id}-seg)`} />
        {[1.18, 0.94, 0.7].map((v, i) => (
          <Polygon key={v} points={faceRect(x0, yPl, 0.12, 0.16, v, i === 2 ? 0.8 : w - 0.2, v + 0.08)} fill="#94A3B8" fillOpacity={0.85} />
        ))}
        <Polygon points={faceRect(x0, yPl, 0.12, 0.16, 0.2, w - 0.16, 0.46)} fill="#4338CA" />
        <Polygon points={faceRect(x0, yPl, 0.12, 0.16, 0.36, w - 0.16, 0.46)} fill={WHITE} fillOpacity={0.22} />
      </G>
    );
  } else if (kind === "saved") {
    const coins = [0, 1, 2, 3];
    const topY = by0 - (0.22 * 4) * IC_S;
    body = (
      <G>
        {coins.map((i) => (
          <IsoCyl
            key={i}
            id={id}
            name={`c${i}`}
            x={1 + (i % 2 ? 0.05 : -0.04)}
            y={1 + (i % 2 ? -0.04 : 0.05)}
            z={0.12 + i * 0.23}
            r={0.72}
            h={0.2}
            color="#F2B233"
            topColor="#FCD667"
          />
        ))}
        <Ellipse cx={bx0 + 0.3} cy={topY + 0.4} rx={1.2247 * 0.5 * IC_S} ry={0.7071 * 0.5 * IC_S} fill="none" stroke="#B7791F" strokeOpacity={0.8} strokeWidth={0.9} />
        <Circle cx={bx0 + 12} cy={topY - 9} r={8} fill={`url(#${id}-glow)`} />
        <Path d={star(bx0 + 12, topY - 9, 5)} fill={WHITE} />
        <Path d={star(bx0 - 13, topY - 4, 2.6)} fill={WHITE} fillOpacity={0.85} />
      </G>
    );
  } else {
    const hs = [0.9, 1.65, 0.7];
    const colors = ["#7C8AA0", "#94A3B8", "#6B7A90"];
    const ttop = ip(2.4, 1.3, 1.95);
    const tleft = ip(-0.1, 0.7, 1.95);
    body = (
      <G>
        {hs.map((h, i) => (
          <IsoBox key={i} id={id} x={i * 0.78} y={0.7} z={0.12} w={0.6} d={0.6} h={h} color={colors[i]} />
        ))}
        <Path d={`M${tleft[0]} ${tleft[1]} L${ttop[0]} ${ttop[1]}`} stroke={WHITE} strokeOpacity={0.85} strokeWidth={1} strokeDasharray="2 2.4" strokeLinecap="round" />
      </G>
    );
  }

  return (
    <Svg width={size} height={(size * IC_H) / IC_W} viewBox={`0 0 ${IC_W} ${IC_H}`}>
      <Defs>
        <LinearGradient id={`${id}-sheen`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={WHITE} stopOpacity={0.42} />
          <Stop offset="1" stopColor={WHITE} stopOpacity={0} />
        </LinearGradient>
        <LinearGradient id={`${id}-side`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={WHITE} stopOpacity={0.12} />
          <Stop offset="1" stopColor="#000000" stopOpacity={0.3} />
        </LinearGradient>
        <LinearGradient id={`${id}-seg`} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={tone.from} />
          <Stop offset="1" stopColor={tone.to} />
        </LinearGradient>
        <RadialGradient id={`${id}-glow`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={tone.from} stopOpacity={0.75} />
          <Stop offset="0.5" stopColor={tone.from} stopOpacity={0.28} />
          <Stop offset="1" stopColor={tone.from} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Ellipse cx={32} cy={30} rx={26} ry={22} fill={`url(#${id}-glow)`} opacity={0.4} />
      <Ellipse cx={34} cy={49} rx={25} ry={9} fill="#000000" fillOpacity={0.22} />
      <IsoBox id={id} x={-0.3} y={-0.3} z={0} w={2.6} d={2.6} h={0.12} color={padColor} />
      {body}
    </Svg>
  );
}

/** Slim rounded progress meter (0..1) for the bottom of a KPI card. */
export function KpiMeter({ value, kind, dark }: { value: number; kind: KpiKind; dark: boolean }) {
  const id = useUid();
  const tone = KPI_TONES[kind];
  const v = clamp01(value);
  const w = v > 0 ? Math.max(4, v * 100) : 0;
  return (
    <Svg width="100%" height={4} viewBox="0 0 100 4" preserveAspectRatio="none">
      <Defs>
        <LinearGradient id={`${id}-fill`} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={tone.from} />
          <Stop offset="1" stopColor={tone.to} />
        </LinearGradient>
      </Defs>
      <Rect x={0} y={0} width={100} height={4} rx={2} fill={dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.07)"} />
      {w > 0 ? <Rect x={0} y={0} width={w} height={4} rx={2} fill={`url(#${id}-fill)`} /> : null}
    </Svg>
  );
}

/* ------------------------------------------------------------------ */
/* Battery vs grid stacked capsule chart                               */
/* ------------------------------------------------------------------ */

export type ConsumptionPoint = { key: string; label: string; battery: number; grid: number };

function niceCeil(v: number) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return m * p;
}

function axisLabel(v: number) {
  if (v >= 1000) return `${+(v / 1000).toFixed(1)}k`;
  if (v >= 10) return String(Math.round(v));
  return String(+v.toFixed(2));
}

const CHART_W = 320;
const CHART_H = 108;

export function ConsumptionChart({
  points,
  unit,
  dark,
  mutedColor,
  gridColor,
}: {
  points: ConsumptionPoint[];
  unit: "Wh" | "kWh";
  dark: boolean;
  mutedColor: string;
  gridColor: string;
}) {
  const id = useUid();
  const left = 32;
  const right = 314;
  const top = 14;
  const bottom = 78;
  const plotH = bottom - top;
  const multiplier = unit === "Wh" ? 1000 : 1;
  const maxValue = Math.max(0, ...points.map((p) => Math.max(p.battery, p.grid) * multiplier));
  const hasData = maxValue > 0;
  const axisMax = hasData ? niceCeil(maxValue) : 1;
  const xAt = (index: number) =>
    points.length > 1
      ? left + (index / (points.length - 1)) * (right - left)
      : (left + right) / 2;
  const yAt = (value: number) => bottom - (value * multiplier / axisMax) * plotH;
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));
  const batteryPoints = points.map((point, index) => ({
    x: xAt(index) - (points.length === 1 ? 3 : 0),
    y: yAt(point.battery),
  }));
  const gridPoints = points.map((point, index) => ({
    x: xAt(index) + (points.length === 1 ? 3 : 0),
    y: yAt(point.grid),
  }));
  const batteryLinePoints =
    points.length === 1
      ? [
          { x: left, y: batteryPoints[0].y },
          { x: right, y: batteryPoints[0].y },
        ]
      : batteryPoints;
  const gridLinePoints =
    points.length === 1
      ? [
          { x: left, y: gridPoints[0].y },
          { x: right, y: gridPoints[0].y },
        ]
      : gridPoints;
  const smoothPath = (series: { x: number; y: number }[]) => {
    if (!series.length) return "";
    return series.reduce((path, point, index) => {
      if (index === 0) return `M${point.x} ${point.y}`;
      const previous = series[index - 1];
      const controlOffset = (point.x - previous.x) * 0.42;
      return `${path} C${previous.x + controlOffset} ${previous.y} ${point.x - controlOffset} ${point.y} ${point.x} ${point.y}`;
    }, "");
  };
  const areaPath = (series: { x: number; y: number }[]) => {
    if (!series.length) return "";
    return `${smoothPath(series)} L${series[series.length - 1].x} ${bottom} L${series[0].x} ${bottom} Z`;
  };

  return (
    <Svg
      width="100%"
      height={scale(CHART_H)}
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      accessibilityRole="image"
      accessibilityLabel="Chart comparing battery and grid consumption"
    >
      <Defs>
        <LinearGradient id={`${id}-bat-area`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={BATTERY} stopOpacity={dark ? 0.24 : 0.18} />
          <Stop offset="1" stopColor={BATTERY} stopOpacity={0.01} />
        </LinearGradient>
        <LinearGradient id={`${id}-grid-area`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={GRID} stopOpacity={dark ? 0.24 : 0.18} />
          <Stop offset="1" stopColor={GRID} stopOpacity={0.01} />
        </LinearGradient>
      </Defs>

      {[0, 0.5, 1].map((fraction, index) => {
        const y = bottom - plotH * fraction;
        const value = axisMax * fraction;
        return (
          <G key={y}>
            <Line
              x1={left}
              y1={y}
              x2={right}
              y2={y}
              stroke={gridColor}
              strokeOpacity={index === 0 ? 0.9 : 0.45}
              strokeWidth={index === 0 ? 1 : 0.7}
              strokeDasharray={index === 0 ? undefined : "2 5"}
              strokeLinecap="round"
            />
            {hasData ? (
              <SvgText
                x={left - 7}
                y={y + 3}
                fill={mutedColor}
                fontSize={8}
                fontFamily={fonts.medium}
                textAnchor="end"
              >
                {axisLabel(value)}
              </SvgText>
            ) : null}
          </G>
        );
      })}

      {hasData ? (
        <SvgText x={left} y={top - 7} fill={mutedColor} fontSize={7} letterSpacing={0.8} fontFamily={fonts.bold}>
          {unit.toUpperCase()}
        </SvgText>
      ) : null}

      {hasData ? (
        <>
          <Line x1={0} y1={bottom} x2={CHART_W} y2={bottom} stroke={gridColor} strokeWidth={0.8} />
          <Path d={areaPath(gridLinePoints)} fill={`url(#${id}-grid-area)`} />
          <Path d={areaPath(batteryLinePoints)} fill={`url(#${id}-bat-area)`} />
          <Path d={smoothPath(gridLinePoints)} fill="none" stroke={GRID} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          <Path d={smoothPath(batteryLinePoints)} fill="none" stroke={BATTERY} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          {points.map((point, index) => (
            index % labelEvery === 0 || index === points.length - 1 ? (
              <G key={point.key}>
                <Circle cx={gridPoints[index].x} cy={gridPoints[index].y} r={3} fill={dark ? "#111923" : WHITE} stroke={GRID} strokeWidth={1.6} />
                <Circle cx={batteryPoints[index].x} cy={batteryPoints[index].y} r={3} fill={dark ? "#111923" : WHITE} stroke={BATTERY} strokeWidth={1.6} />
              </G>
            ) : null
          ))}
          {points.map((point, index) => (
            index % labelEvery === 0 || index === points.length - 1 ? (
              <SvgText
                key={`${point.key}-label`}
                x={xAt(index)}
                y={bottom + 17}
                fill={mutedColor}
                fontSize={8}
                fontFamily={fonts.medium}
                textAnchor="middle"
              >
                {point.label}
              </SvgText>
            ) : null
          ))}
        </>
      ) : null}

      {!hasData ? (
        <G>
          <SvgText x={(left + right) / 2} y={92} fill={mutedColor} fontSize={9} fontFamily={fonts.medium} textAnchor="middle">
            No consumption data for this period
          </SvgText>
        </G>
      ) : null}
    </Svg>
  );
}

/* ------------------------------------------------------------------ */
/* Power source mix: Battery / Grid -> Load flow                       */
/* ------------------------------------------------------------------ */

const MIX_W = 320;
const MIX_H = 184;

type Pt = [number, number];
const bez = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt => {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
};

export function PowerMixVisual({
  batteryKwh,
  gridKwh,
  dark,
  inkColor,
  mutedColor,
  formatValue,
}: {
  batteryKwh: number;
  gridKwh: number;
  dark: boolean;
  inkColor: string;
  mutedColor: string;
  formatValue: (kwh: number) => string;
}) {
  const id = useUid();
  const b = Math.max(0, batteryKwh);
  const g = Math.max(0, gridKwh);
  const total = b + g;
  const sb = total > 0 ? b / total : 0;
  const sg = total > 0 ? g / total : 0;

  const FLOW = 26;
  const wb = b > 0 ? Math.max(3, sb * FLOW) : 0;
  const wg = g > 0 ? Math.max(3, sg * FLOW) : 0;
  const stackTop = 88 - (wb + wg) / 2;
  const endB = stackTop + wb / 2;
  const endG = stackTop + wb + wg / 2;

  const NODE_X = 14;
  const NODE_W = 108;
  const NODE_H = 48;
  const batteryY = 14;
  const gridY = 100;
  const loadX = 226;
  const loadW = 80;

  const nodeFill = dark ? "rgba(255,255,255,0.045)" : "#FFFFFF";

  const flows = [
    { key: "b", w: wb, y0: batteryY + NODE_H / 2, y1: endB, from: BATTERY, to: BATTERY_SOFT, share: sb },
    { key: "g", w: wg, y0: gridY + NODE_H / 2, y1: endG, from: GRID, to: GRID_SOFT, share: sg },
  ];

  const barX = 14;
  const barW = 292;
  const barY = 166;
  const barGap = b > 0 && g > 0 ? 3 : 0;
  const bw = sb * (barW - barGap);
  const gw = sg * (barW - barGap);

  const pillFill = dark ? "#0F172A" : "#FFFFFF";

  return (
    <Svg
      width="100%"
      height={scale(MIX_H)}
      viewBox={`0 0 ${MIX_W} ${MIX_H}`}
      accessibilityRole="image"
      accessibilityLabel={`Power source mix. Battery ${formatValue(b)}, grid ${formatValue(g)}.`}
    >
      <Defs>
        <LinearGradient id={`${id}-nb`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={BATTERY} stopOpacity={dark ? 0.2 : 0.14} />
          <Stop offset="1" stopColor={BATTERY} stopOpacity={0.03} />
        </LinearGradient>
        <LinearGradient id={`${id}-ng`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={GRID} stopOpacity={dark ? 0.22 : 0.14} />
          <Stop offset="1" stopColor={GRID} stopOpacity={0.03} />
        </LinearGradient>
        <LinearGradient id={`${id}-nl`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={VIOLET} stopOpacity={dark ? 0.24 : 0.14} />
          <Stop offset="1" stopColor={VIOLET} stopOpacity={0.04} />
        </LinearGradient>
        <LinearGradient id={`${id}-ib`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={BATTERY_SOFT} />
          <Stop offset="1" stopColor="#EA580C" />
        </LinearGradient>
        <LinearGradient id={`${id}-ig`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={GRID_SOFT} />
          <Stop offset="1" stopColor="#2563EB" />
        </LinearGradient>
        <LinearGradient id={`${id}-il`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor="#C4B5FD" />
          <Stop offset="1" stopColor="#6D28D9" />
        </LinearGradient>
        <LinearGradient id={`${id}-fb`} gradientUnits="userSpaceOnUse" x1={NODE_X + NODE_W} y1="0" x2={loadX} y2="0">
          <Stop offset="0" stopColor={BATTERY} />
          <Stop offset="1" stopColor={mix(BATTERY, VIOLET, 0.55)} />
        </LinearGradient>
        <LinearGradient id={`${id}-fg`} gradientUnits="userSpaceOnUse" x1={NODE_X + NODE_W} y1="0" x2={loadX} y2="0">
          <Stop offset="0" stopColor={GRID} />
          <Stop offset="1" stopColor={mix(GRID, VIOLET, 0.55)} />
        </LinearGradient>
        <LinearGradient id={`${id}-bar-b`} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={BATTERY_SOFT} />
          <Stop offset="1" stopColor={BATTERY} />
        </LinearGradient>
        <LinearGradient id={`${id}-bar-g`} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={GRID_SOFT} />
          <Stop offset="1" stopColor={GRID} />
        </LinearGradient>
      </Defs>

      {/* flow ribbons */}
      {flows.map((f) => {
        const p0: Pt = [NODE_X + NODE_W, f.y0];
        const p1: Pt = [174, f.y0];
        const p2: Pt = [174, f.y1];
        const p3: Pt = [loadX, f.y1];
        const d = `M${p0[0]} ${p0[1]} C${p1[0]} ${p1[1]} ${p2[0]} ${p2[1]} ${p3[0]} ${p3[1]}`;
        if (f.w <= 0) {
          return (
            <Path
              key={f.key}
              d={`M${p0[0]} ${p0[1]} C${p1[0]} ${p1[1]} ${p2[0]} 88 ${p3[0]} 88`}
              stroke={mutedColor}
              strokeOpacity={0.4}
              strokeWidth={1.4}
              strokeDasharray="3 4"
              fill="none"
              strokeLinecap="round"
            />
          );
        }
        const dots = [0.15, 0.3, 0.78, 0.92].map((t) => bez(p0, p1, p2, p3, t));
        const mid = bez(p0, p1, p2, p3, 0.54);
        const pct = `${Math.round(f.share * 100)}%`;
        return (
          <G key={f.key}>
            <Path d={d} stroke={`url(#${id}-f${f.key})`} strokeOpacity={0.22} strokeWidth={f.w + 6} fill="none" />
            <Path d={d} stroke={`url(#${id}-f${f.key})`} strokeWidth={f.w} fill="none" />
            {dots.map((q, i) => (
              <Circle key={i} cx={q[0]} cy={q[1]} r={Math.max(1.1, Math.min(2.4, f.w * 0.2))} fill={WHITE} fillOpacity={0.85} />
            ))}
            {f.share >= 0.04 ? (
              <G>
                <Path
                  d={roundedRect(mid[0] - 16, mid[1] - 8, 32, 16, 8, 8, 8, 8)}
                  fill={pillFill}
                  stroke={f.from}
                  strokeOpacity={0.55}
                  strokeWidth={1}
                />
                <SvgText
                  x={mid[0]}
                  y={mid[1] + 3}
                  fill={inkColor}
                  fontSize={8.5}
                  fontFamily={fonts.extrabold}
                  textAnchor="middle"
                >
                  {pct}
                </SvgText>
              </G>
            ) : null}
          </G>
        );
      })}

      {/* battery node */}
      <Path d={roundedRect(NODE_X, batteryY, NODE_W, NODE_H, 14, 14, 14, 14)} fill={nodeFill} />
      <Path
        d={roundedRect(NODE_X, batteryY, NODE_W, NODE_H, 14, 14, 14, 14)}
        fill={`url(#${id}-nb)`}
        stroke={BATTERY}
        strokeOpacity={0.4}
        strokeWidth={1}
      />
      <Circle cx={NODE_X + 19} cy={batteryY + NODE_H / 2} r={12.5} fill={`url(#${id}-ib)`} />
      <Placed cx={NODE_X + 19} cy={batteryY + NODE_H / 2} s={0.6}>
        <BatteryGlyph level={clamp01(sb)} />
      </Placed>
      <SvgText x={NODE_X + 37} y={batteryY + 20} fill={mutedColor} fontSize={7} letterSpacing={1} fontFamily={fonts.bold}>
        BATTERY
      </SvgText>
      <SvgText x={NODE_X + 37} y={batteryY + 34} fill={inkColor} fontSize={10} fontFamily={fonts.extrabold}>
        {formatValue(b)}
      </SvgText>

      {/* grid node */}
      <Path d={roundedRect(NODE_X, gridY, NODE_W, NODE_H, 14, 14, 14, 14)} fill={nodeFill} />
      <Path
        d={roundedRect(NODE_X, gridY, NODE_W, NODE_H, 14, 14, 14, 14)}
        fill={`url(#${id}-ng)`}
        stroke={GRID}
        strokeOpacity={0.4}
        strokeWidth={1}
      />
      <Circle cx={NODE_X + 19} cy={gridY + NODE_H / 2} r={12.5} fill={`url(#${id}-ig)`} />
      <Placed cx={NODE_X + 19} cy={gridY + NODE_H / 2} s={0.6}>
        <PylonGlyph />
      </Placed>
      <SvgText x={NODE_X + 37} y={gridY + 20} fill={mutedColor} fontSize={7} letterSpacing={1} fontFamily={fonts.bold}>
        GRID
      </SvgText>
      <SvgText x={NODE_X + 37} y={gridY + 34} fill={inkColor} fontSize={10} fontFamily={fonts.extrabold}>
        {formatValue(g)}
      </SvgText>

      {/* load node */}
      <Path d={roundedRect(loadX, 54, loadW, 68, 16, 16, 16, 16)} fill={nodeFill} />
      <Path
        d={roundedRect(loadX, 54, loadW, 68, 16, 16, 16, 16)}
        fill={`url(#${id}-nl)`}
        stroke={VIOLET}
        strokeOpacity={0.4}
        strokeWidth={1}
      />
      <Circle cx={loadX + loadW / 2} cy={73} r={12.5} fill={`url(#${id}-il)`} />
      <Placed cx={loadX + loadW / 2} cy={73} s={0.6}>
        <HomeGlyph />
      </Placed>
      <SvgText
        x={loadX + loadW / 2}
        y={99}
        fill={mutedColor}
        fontSize={7}
        letterSpacing={1}
        fontFamily={fonts.bold}
        textAnchor="middle"
      >
        TOTAL LOAD
      </SvgText>
      <SvgText
        x={loadX + loadW / 2}
        y={112}
        fill={inkColor}
        fontSize={10}
        fontFamily={fonts.extrabold}
        textAnchor="middle"
      >
        {formatValue(total)}
      </SvgText>

      {/* split bar */}
      <Rect x={barX} y={barY} width={barW} height={8} rx={4} fill={dark ? "rgba(255,255,255,0.07)" : "rgba(15,23,42,0.07)"} />
      {b > 0 ? (
        <Rect x={barX} y={barY} width={Math.max(4, bw)} height={8} rx={Math.min(4, Math.max(4, bw) / 2)} fill={`url(#${id}-bar-b)`} />
      ) : null}
      {g > 0 ? (
        <Rect
          x={barX + (b > 0 ? Math.max(4, bw) + barGap : 0)}
          y={barY}
          width={Math.max(4, gw)}
          height={8}
          rx={Math.min(4, Math.max(4, gw) / 2)}
          fill={`url(#${id}-bar-g)`}
        />
      ) : null}
      {total > 0 ? (
        <Rect x={barX + 4} y={barY + 1.2} width={barW - 8} height={2.2} rx={1.1} fill={WHITE} fillOpacity={0.2} />
      ) : null}
      {total <= 0 ? (
        <SvgText x={MIX_W / 2} y={88} fill={mutedColor} fontSize={8} fontFamily={fonts.medium} textAnchor="middle">
          No usage yet
        </SvgText>
      ) : null}
    </Svg>
  );
}