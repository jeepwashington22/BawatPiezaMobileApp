import React, { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, View } from "react-native";
import Svg, { Circle, G, Line, Polygon, Text as SvgText } from "react-native-svg";
import { AppText as Text } from "./app-text";
import { getHeatmapTileColor } from "./heatmap-tile-grid";
import { scale } from "./glass-ui";
import { useTheme } from "../theme";

/**
 * UI-only 3D "hardware link" scene for the Device screen (no data / backend
 * logic lives here). It is built with the SAME SVG engine as the tile scene:
 *  - real 3D geometry, depth-sorted, directional shading, fixed isometric camera
 *  - same slab + triangular heat tiles, control box, battery, utility grid,
 *    same ground shadows, dashed pad, name labels and status chip
 *
 *   TILES --cable--> CONTROL BOX <--cable-- BATTERY      GRID --cable--> CONTROL BOX
 *
 *  linked    : cables are live, energy flows into the control box
 *  unlinking : the tile, battery and grid cables are cut one after another
 *              (spark, plugs pull apart, a gap opens)
 *  unlinked  : all three cables stay cut, parts grey out, red marker per gap,
 *              control box shows the red "shutdown" look
 *
 * Going back from "unlinking" to "linked" (e.g. the unlink failed) plays the
 * cut in reverse, so the cables visibly reconnect.
 */

export type LinkState = "linked" | "unlinking" | "unlinked";

type Props = {
  state: LinkState;
  online?: boolean;
  restarting?: boolean;
};

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedPolygon = Animated.createAnimatedComponent(Polygon);

const BRAND_ORANGE = "#F5A220";
const GRID_GREEN = "#22C55E";
const SHUTDOWN_RED = "#EF4444";
const IDLE_GREY = "#94A3B8";
const SPARK = "#FDE047";
const VB_W = 340;
const VB_H = 206;
const PAD = 8;
const SLAB_H = 0.2;
const TILE_H = 0.07;
const MARGIN = 0.16;
const PAD_M = 0.25;
const VIEW_Z = 1.087; // camera vector (1, 1, VIEW_Z) for our iso projection
const CABLE_Z = 0.06;
const CUT_MS = 1400;
const RELINK_MS = 800;
const PULSE_EVERY_MS = 3200;

// heat values for the 8 triangular tiles (same colour scale as the heatmap)
const TILE_TRAFFIC = [0.82, 0.4, 0.62, 0.95, 0.3, 0.7, 0.52, 0.88];

type V3 = [number, number, number];
type V2 = [number, number];

/* ------------------------------------------------------------------ */
/* colour + lighting helpers (same as the tile scene)                  */
/* ------------------------------------------------------------------ */

function parseColor(c: string): [number, number, number, number] | null {
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) {
      h = h
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
      1,
    ];
  }
  const m = c.match(
    /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+)\s*)?\)$/i,
  );
  if (m) {
    return [
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      m[4] === undefined ? 1 : Number(m[4]),
    ];
  }
  return null;
}

const darkenCache = new Map<string, string | null>();
function darken(c: string, k: number): string | null {
  const key = `${c}|${k.toFixed(2)}`;
  const hit = darkenCache.get(key);
  if (hit !== undefined) return hit;
  const p = parseColor(c);
  const out = p
    ? `rgba(${Math.round(p[0] * k)},${Math.round(p[1] * k)},${Math.round(
        p[2] * k,
      )},${p[3]})`
    : null;
  darkenCache.set(key, out);
  return out;
}

/** colour fading from `a` to `b` */
function mixColor(a: string, b: string, t: number): string {
  const A = parseColor(a);
  const B = parseColor(b);
  if (!A || !B) return a;
  return `rgb(${Math.round(A[0] + (B[0] - A[0]) * t)},${Math.round(
    A[1] + (B[1] - A[1]) * t,
  )},${Math.round(A[2] + (B[2] - A[2]) * t)})`;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const ramp = (v: number, a: number, b: number) => clamp01((v - a) / (b - a));

/** progress of one cable: cuts are staggered so they happen one after another */
const cableProgress = (p: number, delay: number) => {
  const t = clamp01((p - delay) / (1 - 0.28));
  return t * t * (3 - 2 * t);
};

const LIGHT: V3 = (() => {
  const v: V3 = [0.35, -0.6, 0.72];
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
})();
const TOP_SHADE = 0.58 + 0.42 * LIGHT[2];

function shadeK(n: V3): number {
  const lam = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
  return Math.min(1, (0.58 + 0.42 * lam) / TOP_SHADE);
}

/* ------------------------------------------------------------------ */
/* tiny 3D scene graph (same as the tile scene)                        */
/* ------------------------------------------------------------------ */

type Face = {
  key: string;
  pts: V3[];
  n: V3;
  fill: string;
  stroke?: string;
  sw?: number;
  noShade?: boolean;
  doubleSided?: boolean;
  fillOpacity?: number;
  dash?: string;
  anim?: any;
};
type LineItem = { a: V3; b: V3; stroke: string; w: number; opacity?: number };
type Sprite = {
  p: V3;
  r: number;
  minPx?: number;
  fill: string;
  opacity?: number;
};
type Part = {
  id: string;
  center: V3;
  order?: number;
  faces: Face[];
  lines?: LineItem[];
  sprites?: Sprite[];
};
type Group = { id: string; center: V3; layer: number; parts: Part[] };

function boxFaces(
  id: string,
  x: number,
  y: number,
  z: number,
  w: number,
  d: number,
  h: number,
  color: (n: V3) => string,
  extra?: Partial<Face>,
): Face[] {
  const x1 = x + w;
  const y1 = y + d;
  const z1 = z + h;
  const defs: { k: string; n: V3; pts: V3[] }[] = [
    { k: "t", n: [0, 0, 1], pts: [[x, y, z1], [x1, y, z1], [x1, y1, z1], [x, y1, z1]] },
    { k: "px", n: [1, 0, 0], pts: [[x1, y, z], [x1, y1, z], [x1, y1, z1], [x1, y, z1]] },
    { k: "nx", n: [-1, 0, 0], pts: [[x, y, z], [x, y1, z], [x, y1, z1], [x, y, z1]] },
    { k: "py", n: [0, 1, 0], pts: [[x, y1, z], [x1, y1, z], [x1, y1, z1], [x, y1, z1]] },
    { k: "ny", n: [0, -1, 0], pts: [[x, y, z], [x1, y, z], [x1, y, z1], [x, y, z1]] },
  ];
  return defs.map((f) => ({
    key: id + f.k,
    pts: f.pts,
    n: f.n,
    fill: color(f.n),
    ...extra,
  }));
}

function cellRC(k: number, rows: number) {
  const box = Math.floor(k / 2);
  return { col: Math.floor(box / rows), row: box % rows, half: k % 2 };
}

/* ------------------------------------------------------------------ */
/* cables: floor paths that get split at a cut point                   */
/* ------------------------------------------------------------------ */

const polyLen = (path: V2[]) => {
  let total = 0;
  for (let i = 0; i < path.length - 1; i += 1) {
    total += Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
  }
  return total;
};

/** part of the path between two arc lengths */
function slicePath(path: V2[], s0: number, s1: number): V2[] {
  const out: V2[] = [];
  let acc = 0;
  for (let i = 0; i < path.length - 1; i += 1) {
    const [ax, ay] = path[i];
    const [bx, by] = path[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const a = Math.max(s0, acc);
    const b = Math.min(s1, acc + len);
    if (b > a) {
      const ta = (a - acc) / len;
      const tb = (b - acc) / len;
      if (out.length === 0) out.push([ax + (bx - ax) * ta, ay + (by - ay) * ta]);
      out.push([ax + (bx - ax) * tb, ay + (by - ay) * tb]);
    }
    acc += len;
  }
  return out;
}

const pointAt = (path: V2[], s: number): V2 => {
  const part = slicePath(path, 0, Math.max(s, 1e-4));
  return part[part.length - 1] ?? path[0];
};

/* ------------------------------------------------------------------ */
/* static world layout                                                 */
/* ------------------------------------------------------------------ */

function buildWorld() {
  const cells = TILE_TRAFFIC.length;
  const rows = 2;
  const cols = Math.ceil(Math.ceil(cells / 2) / rows);
  const X = cols + MARGIN * 2;
  const Y = rows + MARGIN * 2;
  const yf = Y - 0.7;
  // same parts as the tile scene, spread out so every cable has room to be cut
  const ctrl = { x: X + 1.3, y: yf - 0.9, w: 0.75, d: 0.9, h: 2.0 };
  const bat = { x: ctrl.x + ctrl.w + 1.1, y: yf - 0.8, w: 0.9, d: 0.8, h: 0.9 };
  const grid = { x: bat.x + bat.w + 1.0, y: yf - 0.7, w: 0.7, d: 0.7, h: 1.2 };
  const backW = grid.x + grid.w;
  const backPad = { x0: -PAD_M, y0: -PAD_M, x1: backW + PAD_M, y1: Y + PAD_M };

  const corners: V3[] = [];
  const addBox = (x: number, y: number, z: number, w: number, d: number, h: number) => {
    for (const dx of [0, w])
      for (const dy of [0, d])
        for (const dz of [0, h]) corners.push([x + dx, y + dy, z + dz]);
  };
  addBox(0, 0, 0, X, Y, SLAB_H);
  addBox(ctrl.x, ctrl.y, 0, ctrl.w, ctrl.d, ctrl.h + 0.45);
  addBox(bat.x, bat.y, 0, bat.w, bat.d, bat.h + 0.4);
  addBox(grid.x, grid.y, 0, grid.w, grid.d, grid.h + 1.35);
  addBox(backPad.x0, backPad.y0, 0, backPad.x1 - backPad.x0, backPad.y1 - backPad.y0, 0);

  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;

  let maxAbsX = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of corners) {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    const sx = (dx - dy) * 0.866;
    const sy = (dx + dy) * 0.5 - p[2] * 0.92;
    maxAbsX = Math.max(maxAbsX, Math.abs(sx));
    minY = Math.min(minY, sy);
    maxY = Math.max(maxY, sy);
  }
  const availW = VB_W - PAD * 2;
  const availH = VB_H - PAD * 2 - 6;
  const U = Math.min(availW / (2 * maxAbsX), availH / (maxY - minY));
  const sx0 = VB_W / 2;
  const sy0 = PAD + (availH - (maxY - minY) * U) / 2 - minY * U;

  // three rails in front of the row, nested so none of them cross
  const midX = ctrl.x + ctrl.w / 2;
  const bx = bat.x + bat.w / 2;
  const gx = grid.x + grid.w / 2;
  const cables: {
    key: string;
    path: V2[];
    live: string;
    delay: number;
    cutAt: number;
  }[] = [
    {
      key: "tiles",
      path: [[X, yf + 0.2], [ctrl.x + 0.19, yf + 0.2], [ctrl.x + 0.19, yf]],
      live: BRAND_ORANGE,
      delay: 0,
      cutAt: 0.35,
    },
    {
      key: "battery",
      path: [[bx, yf], [bx, yf + 0.2], [ctrl.x + 0.56, yf + 0.2], [ctrl.x + 0.56, yf]],
      live: BRAND_ORANGE,
      delay: 0.14,
      cutAt: 0.4,
    },
    {
      key: "grid",
      path: [[gx, yf], [gx, yf + 0.5], [midX, yf + 0.5], [midX, yf]],
      live: GRID_GREEN,
      delay: 0.28,
      cutAt: 0.27,
    },
  ];

  return { rows, X, Y, yf, ctrl, bat, grid, backPad, cx, cy, U, sx0, sy0, midX, bx, gx, cables };
}
const WORLD = buildWorld();

/* ------------------------------------------------------------------ */
/* energy particle (same as the tile scene)                            */
/* ------------------------------------------------------------------ */

function FlowParticle({
  points,
  delay,
  duration,
  color,
  onArrive,
}: {
  points: V2[];
  delay: number;
  duration: number;
  color: string;
  onArrive: () => void;
}) {
  const t = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = Animated.sequence([
      Animated.delay(delay),
      Animated.timing(t, {
        toValue: 1,
        duration,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: false,
      }),
    ]);
    anim.start(({ finished }) => {
      if (finished) onArrive();
    });
    return () => anim.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clean: V2[] = [];
  for (const p of points) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.5) clean.push(p);
  }
  if (clean.length < 2) return null;

  const cum = [0];
  for (let i = 1; i < clean.length; i += 1) {
    cum.push(
      cum[i - 1] +
        Math.hypot(clean[i][0] - clean[i - 1][0], clean[i][1] - clean[i - 1][1]),
    );
  }
  const total = cum[cum.length - 1];
  const inputRange = cum.map((v) => v / total);
  const cx = t.interpolate({ inputRange, outputRange: clean.map((p) => p[0]) });
  const cy = t.interpolate({ inputRange, outputRange: clean.map((p) => p[1]) });
  const fade = t.interpolate({
    inputRange: [0, 0.08, 0.92, 1],
    outputRange: [0, 1, 1, 0],
  });
  const glow = t.interpolate({
    inputRange: [0, 0.08, 0.92, 1],
    outputRange: [0, 0.35, 0.35, 0],
  });

  return (
    <>
      <AnimatedCircle cx={cx} cy={cy} r={6} fill={color} fillOpacity={glow} />
      <AnimatedCircle cx={cx} cy={cy} r={2.8} fill="#FFE2A8" fillOpacity={fade} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* component                                                           */
/* ------------------------------------------------------------------ */

export function DeviceLinkScene({ state, online = true, restarting = false }: Props) {
  const { colors: c } = useTheme();
  const surface = parseColor(c.surface) ?? [255, 255, 255, 1];
  const dark = (0.299 * surface[0] + 0.587 * surface[1] + 0.114 * surface[2]) / 255 < 0.4;

  /* ---- cut animation (0 = linked .. 1 = fully cut) ---- */
  const initial = state === "unlinked" ? 1 : 0;
  const cut = useRef(new Animated.Value(initial)).current;
  const target = useRef(initial);
  const [p, setP] = useState(initial);

  useEffect(() => {
    const id = cut.addListener(({ value }) => setP(value));
    return () => cut.removeListener(id);
  }, [cut]);

  useEffect(() => {
    const next = state === "linked" ? 0 : 1;
    if (next === target.current) return;
    target.current = next;
    cut.stopAnimation();
    Animated.timing(cut, {
      toValue: next,
      duration: next === 1 ? CUT_MS : RELINK_MS,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [state, cut]);

  /* ---- energy packets + control box lamp ---- */
  const led = useRef(new Animated.Value(0)).current;
  const ledOp = useMemo(() => led.interpolate({ inputRange: [0, 1], outputRange: [0.25, 1] }), [led]);
  const [flow, setFlow] = useState<{ id: number } | null>(null);
  const flowing = state === "linked" && online && !restarting;

  useEffect(() => {
    if (!flowing) {
      setFlow(null);
      return;
    }
    const fire = () => setFlow({ id: Date.now() });
    fire();
    const id = setInterval(fire, PULSE_EVERY_MS);
    return () => clearInterval(id);
  }, [flowing]);

  const handleArrive = () => {
    led.setValue(1);
    Animated.timing(led, { toValue: 0, duration: 650, useNativeDriver: false }).start();
  };

  useEffect(() => {
    if (!restarting) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(led, { toValue: 1, duration: 350, useNativeDriver: false }),
        Animated.timing(led, { toValue: 0, duration: 350, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      led.setValue(0);
    };
  }, [restarting, led]);

  /* ---------------------------------------------------------------- */
  /* build this frame                                                  */
  /* ---------------------------------------------------------------- */
  const { rows, X, Y, yf, ctrl, bat, grid, backPad, cx, cy, U, sx0, sy0, midX, bx, gx, cables } = WORLD;
  const pr = (pt: V3): V2 => {
    const dx = pt[0] - cx;
    const dy = pt[1] - cy;
    return [(dx - dy) * 0.866 * U + sx0, ((dx + dy) * 0.5 - pt[2] * 0.92) * U + sy0];
  };
  const visible = (v: V3) => v[0] + v[1] + VIEW_Z * v[2] > 0.001;
  const depthOf = (pt: V3) => pt[0] - cx + (pt[1] - cy);
  const ptsStr = (pts: V3[]) =>
    pts
      .map((pt) => {
        const [x, y] = pr(pt);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  const shadowFill = dark ? "rgba(0,0,0,0.5)" : "rgba(10,42,74,0.16)";
  const slabTop = dark ? "#F2F3F7" : "#FFFFFF";
  const edge = dark ? undefined : "rgba(10,42,74,0.12)";
  const BODY = "#E3E6EC";
  const UP: V3 = [0, 0, 1];

  // per-cable progress, split geometry and colour
  const links = cables.map((cb) => {
    const lp = cableProgress(p, cb.delay);
    const len = polyLen(cb.path);
    const gapMax = Math.min(0.9, len * 0.45);
    const gap = gapMax * lp;
    const s = len * cb.cutAt;
    const a = Math.max(0, s - gap / 2);
    const b = Math.min(len, s + gap / 2);
    return {
      ...cb,
      lp,
      gap,
      first: slicePath(cb.path, 0, a),
      second: slicePath(cb.path, b, len),
      e1: pointAt(cb.path, a),
      e2: pointAt(cb.path, b),
      mid: pointAt(cb.path, s),
      color: mixColor(cb.live, IDLE_GREY, lp),
    };
  });
  const tilesLp = links[0].lp;
  const batLp = links[1].lp;
  const gridLp = links[2].lp;
  const cutAmount = ramp(p, 0.2, 1);
  const isCut = state === "unlinked";

  const groups: Group[] = [];

  /* ground: shadows + pad + cables */
  const groundFaces: Face[] = [];
  const padFill = dark ? "rgba(255,255,255,0.045)" : "rgba(10,42,74,0.045)";
  const padStroke = dark ? "rgba(255,255,255,0.22)" : "rgba(10,42,74,0.22)";
  groundFaces.push({
    key: "pad-power",
    n: UP,
    noShade: true,
    doubleSided: true,
    fill: padFill,
    stroke: padStroke,
    sw: 0.8,
    dash: "3 3",
    pts: [
      [backPad.x0, backPad.y0, 0],
      [backPad.x1, backPad.y0, 0],
      [backPad.x1, backPad.y1, 0],
      [backPad.x0, backPad.y1, 0],
    ],
  });
  const shadowQuad = (id: string, x: number, y: number, w: number, d: number, off: number) =>
    groundFaces.push({
      key: `sh-${id}`,
      n: UP,
      noShade: true,
      doubleSided: true,
      fill: shadowFill,
      pts: [
        [x + off, y + off, 0],
        [x + w + off, y + off, 0],
        [x + w + off, y + d + off, 0],
        [x + off, y + d + off, 0],
      ],
    });
  shadowQuad("slab", 0, 0, X, Y, 0.3);
  shadowQuad("ctrl", ctrl.x, ctrl.y, ctrl.w, ctrl.d, 0.25);
  shadowQuad("bat", bat.x, bat.y, bat.w, bat.d, 0.22);
  shadowQuad("grid", grid.x, grid.y, grid.w, grid.d, 0.22);

  const wireLines: LineItem[] = [];
  const wireOp = (online || state !== "linked" ? 0.95 : 0.5) * (1 - 0.35 * 0);
  links.forEach((lk) => {
    const op = wireOp * (1 - 0.4 * lk.lp);
    [lk.first, lk.second].forEach((half) => {
      for (let i = 0; i < half.length - 1; i += 1) {
        wireLines.push({
          a: [half[i][0], half[i][1], CABLE_Z],
          b: [half[i + 1][0], half[i + 1][1], CABLE_Z],
          stroke: lk.color,
          w: 2.2,
          opacity: op,
        });
      }
    });
    // where the cable used to run
    if (lk.gap > 0.05) {
      wireLines.push({
        a: [lk.e1[0], lk.e1[1], CABLE_Z],
        b: [lk.e2[0], lk.e2[1], CABLE_Z],
        stroke: IDLE_GREY,
        w: 1,
        opacity: 0.35 * ramp(lk.lp, 0.3, 0.7),
      });
    }
  });
  groups.push({
    id: "ground",
    center: [cx, cy, 0],
    layer: 0,
    parts: [{ id: "ground", center: [cx, cy, 0], faces: groundFaces, lines: wireLines }],
  });

  /* floor: slab + triangular tiles */
  const slabPart: Part = {
    id: "slab",
    center: [X / 2, Y / 2, 0],
    order: -1,
    faces: boxFaces("slab", 0, 0, 0, X, Y, SLAB_H, (nv) => (nv[2] > 0 ? slabTop : "#D3D8E2"), {
      stroke: edge,
      sw: 0.8,
    }),
  };

  const tileParts: Part[] = TILE_TRAFFIC.map((traffic, k) => {
    const { col, row, half } = cellRC(k, rows);
    const bx0 = MARGIN + col;
    const by0 = MARGIN + row;
    const base: V2[] =
      half === 0
        ? [[bx0, by0], [bx0 + 1, by0], [bx0, by0 + 1]]
        : [[bx0 + 1, by0], [bx0 + 1, by0 + 1], [bx0, by0 + 1]];
    const cx0 = (base[0][0] + base[1][0] + base[2][0]) / 3;
    const cy0 = (base[0][1] + base[1][1] + base[2][1]) / 3;
    const tri: V2[] = base.map(([x, y]) => [cx0 + (x - cx0) * 0.9, cy0 + (y - cy0) * 0.9]);
    const z = SLAB_H;
    const zt = z + TILE_H;
    const color = mixColor(getHeatmapTileColor(traffic), IDLE_GREY, tilesLp);
    const faces: Face[] = [];

    for (let i = 0; i < 3; i += 1) {
      const a = tri[i];
      const b = tri[(i + 1) % 3];
      let nx = b[1] - a[1];
      let ny = -(b[0] - a[0]);
      const mx = (a[0] + b[0]) / 2 - cx0;
      const my = (a[1] + b[1]) / 2 - cy0;
      if (nx * mx + ny * my < 0) {
        nx = -nx;
        ny = -ny;
      }
      const len = Math.hypot(nx, ny) || 1;
      faces.push({
        key: `tile${k}s${i}`,
        n: [nx / len, ny / len, 0],
        fill: color,
        pts: [[a[0], a[1], z], [b[0], b[1], z], [b[0], b[1], zt], [a[0], a[1], zt]],
      });
    }
    faces.push({
      key: `tile${k}t`,
      n: UP,
      fill: color,
      stroke: "rgba(255,255,255,0.28)",
      sw: 0.5,
      pts: tri.map(([x, y]) => [x, y, zt] as V3),
    });
    return { id: `tile${k}`, center: [cx0, cy0, zt] as V3, faces };
  });
  tileParts.sort((a, b) => depthOf(a.center) - depthOf(b.center));
  groups.push({
    id: "floor",
    center: [X / 2, Y / 2, 0],
    layer: 1,
    parts: [slabPart, ...tileParts],
  });

  /* control box */
  {
    const faces = boxFaces("ctrl", ctrl.x, ctrl.y, 0, ctrl.w, ctrl.d, ctrl.h, () => BODY);
    const fy = yf + 0.004;
    const front = (id: string, x0: number, x1: number, z0: number, z1: number, extra: Partial<Face>): Face => ({
      key: id,
      n: [0, 1, 0],
      fill: "none",
      pts: [[x0, fy, z0], [x1, fy, z0], [x1, fy, z1], [x0, fy, z1]],
      ...extra,
    });
    faces.push(
      front("ctrl-door", ctrl.x + 0.1, ctrl.x + ctrl.w - 0.1, 0.15, ctrl.h - 0.15, {
        fill: "rgba(0,0,0,0.05)",
        stroke: "rgba(0,0,0,0.16)",
        sw: 0.7,
        noShade: true,
      }),
      front("ctrl-disp", ctrl.x + 0.17, ctrl.x + ctrl.w - 0.17, ctrl.h - 0.75, ctrl.h - 0.5, {
        fill: "#1F2430",
        noShade: true,
      }),
      front("ctrl-disp-bar", ctrl.x + 0.22, ctrl.x + ctrl.w - 0.3, ctrl.h - 0.67, ctrl.h - 0.58, {
        fill: mixColor(BRAND_ORANGE, SHUTDOWN_RED, cutAmount),
        noShade: true,
      }),
      front("ctrl-led", ctrl.x + 0.17, ctrl.x + 0.27, ctrl.h - 1.0, ctrl.h - 0.9, {
        fill: "#7C8798",
        noShade: true,
      }),
      front("ctrl-led-sd", ctrl.x + 0.14, ctrl.x + 0.3, ctrl.h - 1.03, ctrl.h - 0.87, {
        fill: SHUTDOWN_RED,
        fillOpacity: cutAmount,
        noShade: true,
      }),
      front("ctrl-led-on", ctrl.x + 0.17, ctrl.x + 0.27, ctrl.h - 1.0, ctrl.h - 0.9, {
        fill: "#38BDF8",
        noShade: true,
        anim: cutAmount > 0.5 ? undefined : ledOp,
        fillOpacity: cutAmount > 0.5 ? 0 : undefined,
      }),
    );
    const center: V3 = [ctrl.x + ctrl.w / 2, ctrl.y + ctrl.d / 2, ctrl.h / 2];
    groups.push({
      id: "ctrl",
      layer: 2,
      center,
      parts: [
        {
          id: "ctrl",
          center,
          faces,
          lines: [
            {
              a: [ctrl.x + ctrl.w - 0.2, fy + 0.004, ctrl.h * 0.3],
              b: [ctrl.x + ctrl.w - 0.2, fy + 0.004, ctrl.h * 0.42],
              stroke: "#8A93A3",
              w: 2.2,
            },
          ],
        },
      ],
    });
  }

  /* battery */
  {
    const faces = boxFaces("bat", bat.x, bat.y, 0, bat.w, bat.d, bat.h, () => BODY);
    const fy = yf + 0.004;
    const sx0b = bat.x + 0.12;
    const sx1b = bat.x + bat.w - 0.12;
    const segW = (sx1b - sx0b) / 5;
    const filled = 4;
    const front = (id: string, x0: number, x1: number, z0: number, z1: number, extra: Partial<Face>): Face => ({
      key: id,
      n: [0, 1, 0],
      fill: "none",
      noShade: true,
      pts: [[x0, fy, z0], [x1, fy, z0], [x1, fy, z1], [x0, fy, z1]],
      ...extra,
    });
    faces.push(front("bat-screen", sx0b, sx1b, 0.22, bat.h - 0.22, { fill: "#1F2430" }));
    for (let i = 0; i < 5; i += 1) {
      faces.push(
        front(`bat-seg${i}`, sx0b + i * segW + 0.03, sx0b + (i + 1) * segW - 0.03, 0.27, bat.h - 0.27, {
          fill: i < filled ? mixColor(BRAND_ORANGE, IDLE_GREY, batLp) : "#3A4150",
        }),
      );
    }
    const center: V3 = [bat.x + bat.w / 2, bat.y + bat.d / 2, bat.h / 2];
    groups.push({
      id: "bat",
      layer: 2,
      center,
      parts: [{ id: "bat", center, faces }],
    });
  }

  /* utility grid: transformer cabinet + pylon */
  {
    const faces = boxFaces("grid", grid.x, grid.y, 0, grid.w, grid.d, grid.h, () => "#CBD5E1");
    const fy = yf + 0.004;
    const accent = mixColor(GRID_GREEN, IDLE_GREY, gridLp);
    const front = (id: string, x0: number, x1: number, z0: number, z1: number, extra: Partial<Face>): Face => ({
      key: id,
      n: [0, 1, 0],
      noShade: true,
      fill: "none",
      pts: [[x0, fy, z0], [x1, fy, z0], [x1, fy, z1], [x0, fy, z1]],
      ...extra,
    });
    faces.push(
      front("grid-band", grid.x, grid.x + grid.w, grid.h - 0.28, grid.h - 0.08, { fill: accent }),
      front("grid-panel", grid.x + 0.12, grid.x + grid.w - 0.12, 0.2, grid.h - 0.4, {
        fill: "#1F2430",
        stroke: "rgba(0,0,0,0.2)",
        sw: 0.6,
      }),
      front("grid-led", grid.x + 0.2, grid.x + 0.3, grid.h - 0.62, grid.h - 0.52, {
        fill: mixColor(GRID_GREEN, "#475569", gridLp),
      }),
      front("grid-bar", grid.x + 0.2, grid.x + grid.w - 0.2, 0.3, 0.38, {
        fill: mixColor(GRID_GREEN, "#3A4150", gridLp),
      }),
    );
    const px = grid.x + grid.w / 2;
    const py = grid.y + grid.d / 2;
    const top = grid.h;
    const pole = "#64748B";
    const center: V3 = [px, py, grid.h / 2];
    groups.push({
      id: "grid",
      layer: 2,
      center,
      parts: [
        {
          id: "grid",
          center,
          faces,
          lines: [
            { a: [px, py, top], b: [px, py, top + 0.85], stroke: pole, w: 2 },
            { a: [px - 0.3, py, top + 0.7], b: [px + 0.3, py, top + 0.7], stroke: pole, w: 1.8 },
            { a: [px - 0.22, py, top + 0.45], b: [px + 0.22, py, top + 0.45], stroke: pole, w: 1.6 },
            { a: [px - 0.3, py, top + 0.7], b: [px - 0.3, py, top + 0.6], stroke: pole, w: 1.2 },
            { a: [px + 0.3, py, top + 0.7], b: [px + 0.3, py, top + 0.6], stroke: pole, w: 1.2 },
          ],
          sprites: [
            { p: [px - 0.3, py, top + 0.58], r: 0.05, minPx: 2, fill: accent },
            { p: [px + 0.3, py, top + 0.58], r: 0.05, minPx: 2, fill: accent },
            { p: [px, py, top + 0.88], r: 0.05, minPx: 2, fill: accent },
            { p: [px, yf, grid.h / 2], r: 0.8, fill: GRID_GREEN, opacity: 0.16 * (1 - gridLp) },
          ],
        },
      ],
    });
  }

  groups.sort((a, b) => a.layer - b.layer || depthOf(a.center) - depthOf(b.center));

  /* ---- painter ---- */
  const renderFace = (f: Face) => {
    if (!f.doubleSided && !visible(f.n)) return null;
    const points = ptsStr(f.pts);
    let fill = f.fill;
    let ov: { fill: string; opacity: number } | undefined;
    if (!f.noShade && fill !== "none") {
      const k = shadeK(f.n);
      if (k < 0.995) {
        const d = darken(fill, k);
        if (d) fill = d;
        else ov = { fill: "#000000", opacity: 1 - k };
      }
    }
    const Poly: any = f.anim ? AnimatedPolygon : Polygon;
    return (
      <React.Fragment key={f.key}>
        <Poly
          points={points}
          fill={fill}
          fillOpacity={f.anim ?? f.fillOpacity}
          stroke={f.stroke}
          strokeWidth={f.sw}
          strokeDasharray={f.dash}
        />
        {ov && <Polygon points={points} fill={ov.fill} fillOpacity={ov.opacity} />}
      </React.Fragment>
    );
  };

  const renderPart = (part: Part) => (
    <React.Fragment key={part.id}>
      {part.faces.map(renderFace)}
      {part.lines?.map((l, i) => {
        const [x1, y1] = pr(l.a);
        const [x2, y2] = pr(l.b);
        return (
          <Line
            key={`${part.id}-l${i}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={l.stroke}
            strokeWidth={l.w}
            strokeOpacity={l.opacity}
            strokeLinecap="round"
          />
        );
      })}
      {part.sprites?.map((s, i) => {
        if ((s.opacity ?? 1) <= 0.005) return null;
        const [sx, sy] = pr(s.p);
        return (
          <Circle
            key={`${part.id}-s${i}`}
            cx={sx}
            cy={sy}
            r={Math.max(s.minPx ?? 0, s.r * U)}
            fill={s.fill}
            fillOpacity={s.opacity ?? 1}
          />
        );
      })}
    </React.Fragment>
  );

  /* ---- status chip (same style as the tile scene's supplier chip) ---- */
  const ink = dark ? "#FFFFFF" : "#0A2A4A";
  const hintColor = dark ? "rgba(255,255,255,0.55)" : "rgba(10,42,74,0.55)";
  const chipColor =
    isCut ? SHUTDOWN_RED : state === "unlinking" ? BRAND_ORANGE : online ? GRID_GREEN : BRAND_ORANGE;
  const chipText = isCut
    ? "DISCONNECTED · hardware cut from control box"
    : state === "unlinking"
      ? "Cutting links to the control box..."
      : restarting
        ? "Restarting hub..."
        : online
          ? "Linked to the control box"
          : "Linked · waiting for the hub";

  const a11y = isCut
    ? "3D diagram: tiles, battery and grid are cut from the control panel"
    : state === "unlinking"
      ? "3D diagram: cutting the cables between the control panel, tiles, battery and grid"
      : "3D diagram: tiles, battery and grid are linked to the control panel";

  return (
    <View
      style={{ width: "100%", aspectRatio: VB_W / VB_H }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={a11y}
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${VB_W} ${VB_H}`}>
        {groups.map((g) => {
          const parts = [...g.parts].sort(
            (a, b) =>
              (a.order ?? 0) - (b.order ?? 0) ||
              ((a.order ?? 0) < 0 ? 0 : depthOf(a.center) - depthOf(b.center)),
          );
          return <G key={g.id}>{parts.map(renderPart)}</G>;
        })}

        {/* plugs, sparks and break markers on top of the scene */}
        {links.map((lk) => {
          const [mx, my] = pr([lk.mid[0], lk.mid[1], 0.14]);
          const burst = Math.sin(Math.PI * ramp(lk.lp, 0, 0.5));
          const mark = ramp(lk.lp, 0.8, 1);
          const [m2x, m2y] = pr([lk.mid[0], lk.mid[1], 0.6]);
          return (
            <G key={`fx-${lk.key}`}>
              {lk.lp > 0.02
                ? [lk.e1, lk.e2].map((e, i) => {
                    const [px, py] = pr([e[0], e[1], CABLE_Z]);
                    return (
                      <Circle
                        key={i}
                        cx={px}
                        cy={py}
                        r={2.4}
                        fill={mixColor("#E2E8F0", "#64748B", lk.lp * 0.5)}
                        stroke="rgba(10,42,74,0.35)"
                        strokeWidth={0.6}
                      />
                    );
                  })
                : null}
              {burst > 0.02 ? (
                <G>
                  <Circle cx={mx} cy={my} r={4 + 7 * burst} fill={SPARK} fillOpacity={0.35 * burst} />
                  {Array.from({ length: 8 }, (_, k) => {
                    const ang = (k / 8) * Math.PI * 2 + 0.3;
                    const r1 = 5 + 9 * burst;
                    return (
                      <Line
                        key={k}
                        x1={mx + Math.cos(ang) * 3}
                        y1={my + Math.sin(ang) * 3}
                        x2={mx + Math.cos(ang) * r1}
                        y2={my + Math.sin(ang) * r1}
                        stroke={SPARK}
                        strokeWidth={1.6}
                        strokeLinecap="round"
                        strokeOpacity={burst}
                      />
                    );
                  })}
                </G>
              ) : null}
              {mark > 0.02 ? (
                <G opacity={mark}>
                  <Circle cx={m2x} cy={m2y} r={5} fill={SHUTDOWN_RED} stroke={dark ? "#0A2A4A" : "#FFFFFF"} strokeWidth={1.2} />
                  <Line x1={m2x - 2} y1={m2y - 2} x2={m2x + 2} y2={m2y + 2} stroke="#FFFFFF" strokeWidth={1.4} strokeLinecap="round" />
                  <Line x1={m2x + 2} y1={m2y - 2} x2={m2x - 2} y2={m2y + 2} stroke="#FFFFFF" strokeWidth={1.4} strokeLinecap="round" />
                </G>
              ) : null}
            </G>
          );
        })}

        {/* box names */}
        {(() => {
          const lbl = (key: string, pt: V3, text: string, color: string = ink) => {
            const [lx, ly] = pr(pt);
            return (
              <SvgText
                key={key}
                x={lx}
                y={ly}
                fontSize={6.5}
                fontWeight="700"
                fill={color}
                textAnchor="middle"
              >
                {text}
              </SvgText>
            );
          };
          return [
            lbl("l-tiles", [X / 2, -0.05, 0.45], "TILES"),
            lbl(
              "l-ctrl",
              [midX, ctrl.y + ctrl.d / 2, ctrl.h + 0.25],
              "CONTROL BOX",
              isCut ? SHUTDOWN_RED : ink,
            ),
            lbl("l-bat", [bx, bat.y + bat.d / 2, bat.h + 0.25], "BATTERY"),
            lbl("l-grid", [gx, grid.y + grid.d / 2, grid.h + 1.2], "GRID", flowing ? GRID_GREEN : ink),
          ];
        })()}

        {/* energy flowing from each part into the control box */}
        {flow &&
          cables.flatMap((cb) =>
            [0, 1].map((i) => (
              <FlowParticle
                key={`${flow.id}-${cb.key}-${i}`}
                points={cb.path.map(([x, y]) => pr([x, y, 0.1]))}
                delay={i * 150}
                duration={1100}
                color={cb.live}
                onArrive={handleArrive}
              />
            )),
          )}
      </Svg>

      <View pointerEvents="none" style={{ position: "absolute", left: scale(2), top: scale(2) }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: scale(6),
            paddingVertical: scale(3),
            borderRadius: scale(10),
            backgroundColor: dark ? "rgba(255,255,255,0.1)" : "rgba(10,42,74,0.07)",
            alignSelf: "flex-start",
          }}
        >
          <View
            style={{
              width: scale(6),
              height: scale(6),
              borderRadius: scale(3),
              marginRight: scale(4),
              backgroundColor: chipColor,
            }}
          />
          <Text
            style={{
              fontSize: scale(7),
              fontWeight: isCut ? "700" : undefined,
              color: isCut ? SHUTDOWN_RED : ink,
            }}
          >
            {chipText}
          </Text>
        </View>
      </View>

      <Text
        pointerEvents="none"
        style={{
          position: "absolute",
          left: scale(2),
          bottom: 0,
          fontSize: scale(6.5),
          color: hintColor,
        }}
      >
        Tiles · Control box · Battery · Grid
      </Text>
    </View>
  );
}