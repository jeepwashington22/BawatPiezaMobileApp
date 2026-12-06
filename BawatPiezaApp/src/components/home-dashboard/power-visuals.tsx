import React from "react";
import { Animated, Easing } from "react-native";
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

/**
 * Premium pseudo-3D SVG visuals for the dashboard (UI only, no telemetry logic).
 *  - PowerModeScene : isometric grid substation -> control hub -> LiFePO4 battery,
 *                     lit for the active power mode, with an OFFLINE variant.
 *  - MetricScene3D  : isometric object per reading (voltage / current / power / energy).
 * Same fixed isometric camera + palette as the tile heat scene.
 */

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedEllipse = Animated.createAnimatedComponent(Ellipse);
const AnimatedPath = Animated.createAnimatedComponent(Path);

const BRAND_ORANGE = "#F5A220";
const GRID_GREEN = "#22C55E";
const SHUTDOWN_RED = "#EF4444";
const IDLE_GREY = "#94A3B8";
const SKY_BLUE = "#38BDF8";
const VIOLET = "#A78BFA";

/* ------------------------------------------------------------------ */
/* iso projection + colour helpers                                     */
/* ------------------------------------------------------------------ */

type P = [number, number];
type G3 = { p: (x: number, y: number, z: number) => P; s: number };

const KX = 0.8660254;
const KY = 0.5;

function makeG(s: number, ox: number, oy: number): G3 {
  return {
    s,
    p: (x, y, z) => [ox + (x - y) * KX * s, oy + (x + y) * KY * s - z * s],
  };
}

const pts = (a: P[]) => a.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(" ");
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function shade(hex: string, amt: number): string {
  const h = hex.replace("#", "");
  const f = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const r = parseInt(f.slice(0, 2), 16);
  const g = parseInt(f.slice(2, 4), 16);
  const b = parseInt(f.slice(4, 6), 16);
  const t = amt < 0 ? 0 : 255;
  const k = Math.abs(amt);
  const m = (v: number) => Math.round(v + (t - v) * k);
  const hx = (v: number) => m(v).toString(16).padStart(2, "0");
  return `#${hx(r)}${hx(g)}${hx(b)}`;
}

/** point on a horizontal circle, addressed by SCREEN angle phi (deg, y down). */
function ringPt(g: G3, cx: number, cy: number, z: number, r: number, phi: number): P {
  const th = ((phi - 45) * Math.PI) / 180;
  return g.p(cx + r * Math.cos(th), cy + r * Math.sin(th), z);
}

function ringPath(g: G3, cx: number, cy: number, z: number, r: number, a0: number, a1: number) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 8));
  const out: P[] = [];
  for (let i = 0; i <= n; i++) out.push(ringPt(g, cx, cy, z, r, a0 + ((a1 - a0) * i) / n));
  return out;
}

/* ------------------------------------------------------------------ */
/* animation hooks                                                     */
/* ------------------------------------------------------------------ */

function usePulse(active: boolean, ms = 1500) {
  const v = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!active) {
      v.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: ms, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
        Animated.timing(v, { toValue: 0, duration: ms, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, ms, v]);
  return v;
}

function useFlow(active: boolean, ms = 1300) {
  const v = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!active) {
      v.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(v, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: false }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, ms, v]);
  return v;
}

/* ------------------------------------------------------------------ */
/* 3D primitives                                                       */
/* ------------------------------------------------------------------ */

function SharedDefs({ uid }: { uid: string }) {
  return (
    <Defs>
      <LinearGradient id={`${uid}-sheen`} x1="0" y1="0" x2="1" y2="1">
        <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.42} />
        <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
      </LinearGradient>
      <LinearGradient id={`${uid}-side`} x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.1} />
        <Stop offset="1" stopColor="#000000" stopOpacity={0.28} />
      </LinearGradient>
      <LinearGradient id={`${uid}-glass`} x1="0" y1="0" x2="1" y2="1">
        <Stop offset="0" stopColor="#1B2A41" />
        <Stop offset="1" stopColor="#060B14" />
      </LinearGradient>
    </Defs>
  );
}

function GlowDef({ id, color, peak = 0.6 }: { id: string; color: string; peak?: number }) {
  return (
    <RadialGradient id={id} cx="50%" cy="50%" r="50%">
      <Stop offset="0" stopColor={color} stopOpacity={peak} />
      <Stop offset="0.5" stopColor={color} stopOpacity={peak * 0.35} />
      <Stop offset="1" stopColor={color} stopOpacity={0} />
    </RadialGradient>
  );
}

type BoxProps = {
  g: G3;
  uid: string;
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  color: string;
};

function Box({ g, uid, x, y, z, w, d, h, color }: BoxProps) {
  const { p } = g;
  const L = [p(x, y + d, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x, y + d, z + h)];
  const R = [p(x + w, y + d, z), p(x + w, y, z), p(x + w, y, z + h), p(x + w, y + d, z + h)];
  const T = [p(x, y, z + h), p(x + w, y, z + h), p(x + w, y + d, z + h), p(x, y + d, z + h)];
  return (
    <G>
      <Polygon points={pts(L)} fill={shade(color, -0.06)} />
      <Polygon points={pts(L)} fill={`url(#${uid}-side)`} />
      <Polygon points={pts(R)} fill={shade(color, -0.36)} />
      <Polygon points={pts(T)} fill={shade(color, 0.22)} />
      <Polygon points={pts(T)} fill={`url(#${uid}-sheen)`} />
      <Polyline points={pts([T[1], T[2], T[3]])} stroke="#FFFFFF" strokeOpacity={0.4} strokeWidth={0.6} fill="none" />
      <Line x1={L[1][0]} y1={L[1][1]} x2={L[2][0]} y2={L[2][1]} stroke="#FFFFFF" strokeOpacity={0.16} strokeWidth={0.6} />
    </G>
  );
}

type CylProps = {
  g: G3;
  uid: string;
  id: string;
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  color: string;
  topColor?: string;
};

function Cyl({ g, uid, id, x, y, z, r, h, color, topColor }: CylProps) {
  const [cx, by] = g.p(x, y, z);
  const rx = 1.2247 * r * g.s;
  const ry = 0.7071 * r * g.s;
  const ty = by - h * g.s;
  const gid = `${uid}-${id}`;
  return (
    <G>
      <Defs>
        <LinearGradient id={gid} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={shade(color, -0.42)} />
          <Stop offset="0.3" stopColor={shade(color, 0.3)} />
          <Stop offset="0.55" stopColor={color} />
          <Stop offset="1" stopColor={shade(color, -0.5)} />
        </LinearGradient>
      </Defs>
      <Path
        d={`M${cx - rx} ${ty} L${cx - rx} ${by} A${rx} ${ry} 0 0 0 ${cx + rx} ${by} L${cx + rx} ${ty} Z`}
        fill={`url(#${gid})`}
      />
      <Ellipse cx={cx} cy={ty} rx={rx} ry={ry} fill={topColor ?? shade(color, 0.34)} />
      <Ellipse cx={cx} cy={ty} rx={rx} ry={ry} fill={`url(#${uid}-sheen)`} />
      <Ellipse cx={cx} cy={ty} rx={rx} ry={ry} fill="none" stroke="#FFFFFF" strokeOpacity={0.35} strokeWidth={0.5} />
    </G>
  );
}

/** polygon drawn on the left face (plane y = yPlane) using face coords (u right, v up). */
function facePts(g: G3, x0: number, yPlane: number, z0: number, list: [number, number][]) {
  return pts(list.map(([u, v]) => g.p(x0 + u, yPlane, z0 + v)));
}

const BOLT: [number, number][] = [
  [0.58, 1],
  [0.16, 0.48],
  [0.44, 0.48],
  [0.32, 0],
  [0.84, 0.62],
  [0.56, 0.62],
];

/* ------------------------------------------------------------------ */
/* POWER MODE SCENE                                                    */
/* ------------------------------------------------------------------ */

export type SceneMode = "grid" | "battery" | "shutdown";

type PowerModeSceneProps = {
  mode: SceneMode;
  offline: boolean;
  batteryPct: number | null;
  dark: boolean;
  uid?: string;
};

function PowerModeSceneImpl({ mode, offline, batteryPct, dark, uid = "pm" }: PowerModeSceneProps) {
  const g = makeG(8, 160, 30);
  const { p } = g;

  const liveG = !offline && mode === "grid";
  const liveB = !offline && mode === "battery";
  const liveH = !offline && mode !== "shutdown";
  const accG = mode === "grid" ? GRID_GREEN : IDLE_GREY;
  const accB = mode === "battery" ? BRAND_ORANGE : IDLE_GREY;
  const accH = offline ? IDLE_GREY : mode === "shutdown" ? SHUTDOWN_RED : mode === "grid" ? GRID_GREEN : BRAND_ORANGE;
  const tint = offline ? SHUTDOWN_RED : accH;

  const pulse = usePulse(!offline && mode !== "shutdown");
  const flow = useFlow(liveG || liveB);
  const glowOp = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  const flowFwd = flow.interpolate({ inputRange: [0, 1], outputRange: [0, -9] });
  const flowRev = flow.interpolate({ inputRange: [0, 1], outputRange: [0, 9] });

  const plinth = dark ? "#243044" : "#CBD5E1";
  const ink = dark ? "#94A3B8" : "#64748B";
  const cableBody = dark ? "#0B1220" : "#334155";
  const pct = batteryPct === null || !Number.isFinite(batteryPct) ? 0 : clamp01(batteryPct / 100) * 100;

  // layout: substation S (0,12)  ->  hub H (6,6)  ->  battery B (12,0)
  const S = { x: 0, y: 12 };
  const H = { x: 6, y: 6 };
  const B = { x: 12, y: 0 };

  const c1: P[] = [p(2.5, 12, 0), p(6, 12, 0), p(6, 8.5, 0)];
  const c2: P[] = [p(8.5, 6, 0), p(12, 6, 0), p(12, 2.5, 0)];
  const d1 = `M${c1[0][0]} ${c1[0][1]} L${c1[1][0]} ${c1[1][1]} L${c1[2][0]} ${c1[2][1]}`;
  const d2 = `M${c2[0][0]} ${c2[0][1]} L${c2[1][0]} ${c2[1][1]} L${c2[2][0]} ${c2[2][1]}`;
  const d2rev = `M${c2[2][0]} ${c2[2][1]} L${c2[1][0]} ${c2[1][1]} L${c2[0][0]} ${c2[0][1]}`;

  const cable = (d: string, color: string, live: boolean, dashOffset: Animated.AnimatedInterpolation<number>, key: string) => (
    <G key={key}>
      <Path d={d} stroke="#000000" strokeOpacity={0.22} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <Path d={d} stroke={cableBody} strokeWidth={4.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <Path
        d={d}
        stroke={live ? color : "#475569"}
        strokeOpacity={live ? 0.95 : 0.6}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        strokeDasharray={offline ? "3 4" : undefined}
      />
      {live && (
        <AnimatedPath
          d={d}
          stroke="#FFFFFF"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          strokeDasharray="0.1 8.9"
          strokeDashoffset={dashOffset}
        />
      )}
    </G>
  );

  const label = (cx: number, cy: number, text: string, color: string) => {
    const [lx, ly] = p(cx + 2.5, cy + 2.5, 0);
    return (
      <SvgText x={lx} y={ly + 11} fill={color} fontSize={7} fontWeight="700" letterSpacing={0.9} textAnchor="middle">
        {text}
      </SvgText>
    );
  };

  /* --- grid substation --- */
  const sPlinthTop = 0.4;
  const subTop = sPlinthTop + 2.4;
  const sub = (
    <G>
      <Box g={g} uid={uid} x={S.x - 2.5} y={S.y - 2.5} z={0} w={5} d={5} h={sPlinthTop} color={plinth} />
      <Box g={g} uid={uid} x={S.x - 1.8} y={S.y - 1.8} z={sPlinthTop} w={3.6} d={3.6} h={2.4} color="#5B6B82" />
      <Polygon
        points={pts([p(S.x - 1.8, S.y + 1.8, 0.95), p(S.x + 1.8, S.y + 1.8, 0.95), p(S.x + 1.8, S.y + 1.8, 1.35), p(S.x - 1.8, S.y + 1.8, 1.35)])}
        fill={accG}
        fillOpacity={liveG ? 0.95 : 0.4}
      />
      {[-1, 0, 1].map((k) => (
        <Cyl
          key={k}
          g={g}
          uid={uid}
          id={`ins${k + 1}`}
          x={S.x + k * 1.0}
          y={S.y - k * 1.0}
          z={subTop}
          r={0.38}
          h={1.5}
          color="#E2E8F0"
          topColor={accG}
        />
      ))}
      {liveG && (
        <AnimatedEllipse cx={p(S.x, S.y, subTop + 1.5)[0]} cy={p(S.x, S.y, subTop + 1.5)[1]} rx={26} ry={14} fill={`url(#${uid}-gg)`} opacity={glowOp} />
      )}
    </G>
  );

  /* --- control hub --- */
  const hubX0 = H.x - 1.2;
  const hubPlane = H.y + 1.6;
  const hubZ0 = sPlinthTop + 0.6;
  const faceBorder = [
    [0, 0],
    [2.4, 0],
    [2.4, 1.6],
    [0, 1.6],
  ] as [number, number][];
  const ringFace = (cx: number, cy: number, r: number, a0: number, a1: number) => {
    const out: [number, number][] = [];
    const n = 18;
    for (let i = 0; i <= n; i++) {
      const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return facePts(g, hubX0, hubPlane, hubZ0, out);
  };
  const batBars = (frac: number) =>
    [0, 1, 2].map((i) => {
      const x0 = 0.7 + i * 0.36;
      const on = frac > i / 3 + 0.02;
      return (
        <Polygon
          key={i}
          points={facePts(g, hubX0, hubPlane, hubZ0, [
            [x0, 0.45],
            [x0 + 0.28, 0.45],
            [x0 + 0.28, 1.15],
            [x0, 1.15],
          ])}
          fill={on ? BRAND_ORANGE : "#334155"}
        />
      );
    });

  const screenGlyph = offline ? (
    <G>
      {[0, 1, 2].map((i) => (
        <Polygon
          key={i}
          points={facePts(g, hubX0, hubPlane, hubZ0, [
            [0.8 + i * 0.28, 0.4],
            [0.8 + i * 0.28 + 0.2, 0.4],
            [0.8 + i * 0.28 + 0.2, 0.55 + i * 0.28],
            [0.8 + i * 0.28, 0.55 + i * 0.28],
          ])}
          fill="#64748B"
        />
      ))}
      <Polyline points={facePts(g, hubX0, hubPlane, hubZ0, [[0.65, 1.3], [1.75, 0.3]])} stroke={SHUTDOWN_RED} strokeWidth={1.6} strokeLinecap="round" fill="none" />
    </G>
  ) : mode === "shutdown" ? (
    <G>
      <Polyline points={ringFace(1.2, 0.8, 0.46, -50, 230)} stroke={SHUTDOWN_RED} strokeWidth={1.5} strokeLinecap="round" fill="none" />
      <Polyline points={facePts(g, hubX0, hubPlane, hubZ0, [[1.2, 0.8], [1.2, 1.3]])} stroke={SHUTDOWN_RED} strokeWidth={1.5} strokeLinecap="round" fill="none" />
    </G>
  ) : mode === "grid" ? (
    <Polygon
      points={facePts(g, hubX0, hubPlane, hubZ0, BOLT.map(([u, v]) => [1.2 + (u - 0.5) * 0.95, 0.8 + (v - 0.5) * 1.1] as [number, number]))}
      fill={GRID_GREEN}
    />
  ) : (
    <G>
      <Polygon points={facePts(g, hubX0, hubPlane, hubZ0, [[0.55, 0.3], [1.85, 0.3], [1.85, 1.3], [0.55, 1.3]])} fill="none" stroke={BRAND_ORANGE} strokeWidth={0.9} />
      {batBars(pct / 100)}
    </G>
  );

  const hub = (
    <G>
      <Box g={g} uid={uid} x={H.x - 2.5} y={H.y - 2.5} z={0} w={5} d={5} h={sPlinthTop} color={plinth} />
      <Box g={g} uid={uid} x={H.x - 1.6} y={H.y - 1.6} z={sPlinthTop} w={3.2} d={3.2} h={2.6} color={dark ? "#1F2937" : "#334155"} />
      <Polygon points={facePts(g, hubX0, hubPlane, hubZ0, faceBorder)} fill={`url(#${uid}-glass)`} stroke={accH} strokeOpacity={liveH ? 0.9 : 0.4} strokeWidth={0.8} />
      {screenGlyph}
      <Circle cx={p(H.x + 1.2, H.y - 1.2, sPlinthTop + 2.6)[0]} cy={p(H.x + 1.2, H.y - 1.2, sPlinthTop + 2.6)[1]} r={1.6} fill={accH} />
      {liveH && (
        <AnimatedEllipse cx={p(H.x, H.y, sPlinthTop + 2.2)[0]} cy={p(H.x, H.y, sPlinthTop + 2.2)[1]} rx={30} ry={16} fill={`url(#${uid}-hg)`} opacity={glowOp} />
      )}
    </G>
  );

  /* --- battery pack --- */
  const bX0 = B.x - 1.7;
  const bPlane = B.y + 1.7;
  const bZ0 = sPlinthTop + 0.45;
  const cells = [0, 1, 2, 3].map((i) => {
    const x0 = 0.4 + i * 0.7;
    const frac = clamp01(pct / 25 - i);
    const full = [[x0, 0], [x0 + 0.5, 0], [x0 + 0.5, 1.9], [x0, 1.9]] as [number, number][];
    const fill = [[x0, 0], [x0 + 0.5, 0], [x0 + 0.5, 1.9 * frac], [x0, 1.9 * frac]] as [number, number][];
    return (
      <G key={i}>
        <Polygon points={facePts(g, bX0, bPlane, bZ0, full)} fill="#0B1220" />
        {frac > 0 && <Polygon points={facePts(g, bX0, bPlane, bZ0, fill)} fill={accB} fillOpacity={liveB ? 1 : 0.55} />}
      </G>
    );
  });
  const bTop = sPlinthTop + 2.8;
  const bat = (
    <G>
      <Box g={g} uid={uid} x={B.x - 2.5} y={B.y - 2.5} z={0} w={5} d={5} h={sPlinthTop} color={plinth} />
      <Box g={g} uid={uid} x={B.x - 1.7} y={B.y - 1.7} z={sPlinthTop} w={3.4} d={3.4} h={2.8} color="#475569" />
      {cells}
      <Cyl g={g} uid={uid} id="t1" x={B.x - 0.7} y={B.y + 0.7} z={bTop} r={0.34} h={0.35} color="#CBD5E1" />
      <Cyl g={g} uid={uid} id="t2" x={B.x + 0.7} y={B.y - 0.7} z={bTop} r={0.34} h={0.35} color={accB} />
      {liveB && (
        <AnimatedEllipse cx={p(B.x, B.y, bTop)[0]} cy={p(B.x, B.y, bTop)[1]} rx={28} ry={15} fill={`url(#${uid}-bg)`} opacity={glowOp} />
      )}
    </G>
  );

  const badgeAt = p(H.x, H.y, sPlinthTop + 5.4);

  return (
    <Svg width="100%" height="100%" viewBox="0 0 320 114" preserveAspectRatio="xMidYMid meet">
      <SharedDefs uid={uid} />
      <Defs>
        <GlowDef id={`${uid}-gg`} color={GRID_GREEN} />
        <GlowDef id={`${uid}-hg`} color={accH} />
        <GlowDef id={`${uid}-bg`} color={BRAND_ORANGE} />
        <GlowDef id={`${uid}-bd`} color={SHUTDOWN_RED} peak={0.75} />
        <LinearGradient id={`${uid}-bgfill`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={tint} stopOpacity={dark ? 0.2 : 0.16} />
          <Stop offset="1" stopColor={tint} stopOpacity={dark ? 0.04 : 0.03} />
        </LinearGradient>
      </Defs>
      <Rect x={0.5} y={0.5} width={319} height={113} rx={16} fill={`url(#${uid}-bgfill)`} stroke={tint} strokeOpacity={0.22} strokeWidth={0.8} />
      {/* soft floor reflection */}
      <Ellipse cx={160} cy={84} rx={140} ry={22} fill={tint} fillOpacity={dark ? 0.07 : 0.06} />

      <G opacity={offline ? 0.5 : 1}>
        {cable(d1, GRID_GREEN, liveG, flowFwd, "c1")}
        {mode === "battery"
          ? cable(d2rev, BRAND_ORANGE, liveB, flowFwd, "c2")
          : cable(d2, IDLE_GREY, false, flowRev, "c2")}
        {sub}
        {hub}
        {bat}
        {label(S.x, S.y, liveG ? "GRID · LIVE" : mode === "grid" ? "GRID" : "GRID · STANDBY", liveG ? GRID_GREEN : ink)}
        {label(H.x, H.y, "CONTROL HUB", ink)}
        {label(B.x, B.y, liveB ? "BATTERY · LIVE" : "BATTERY · STANDBY", liveB ? BRAND_ORANGE : ink)}
      </G>

      {offline && (
        <G>
          <Circle cx={badgeAt[0]} cy={badgeAt[1]} r={20} fill={`url(#${uid}-bd)`} />
          <Circle cx={badgeAt[0]} cy={badgeAt[1]} r={8.5} fill={SHUTDOWN_RED} stroke="#FFFFFF" strokeOpacity={0.85} strokeWidth={1} />
          <Line x1={badgeAt[0] - 3} y1={badgeAt[1] - 3} x2={badgeAt[0] + 3} y2={badgeAt[1] + 3} stroke="#FFFFFF" strokeWidth={1.6} strokeLinecap="round" />
          <Line x1={badgeAt[0] + 3} y1={badgeAt[1] - 3} x2={badgeAt[0] - 3} y2={badgeAt[1] + 3} stroke="#FFFFFF" strokeWidth={1.6} strokeLinecap="round" />
          <SvgText x={badgeAt[0]} y={badgeAt[1] - 13} fill={SHUTDOWN_RED} fontSize={7} fontWeight="800" letterSpacing={1.2} textAnchor="middle">
            OFFLINE
          </SvgText>
        </G>
      )}
    </Svg>
  );
}

export const PowerModeScene = React.memo(PowerModeSceneImpl, (a, b) => {
  const pa = a.batteryPct === null ? null : Math.round(a.batteryPct);
  const pb = b.batteryPct === null ? null : Math.round(b.batteryPct);
  return a.mode === b.mode && a.offline === b.offline && a.dark === b.dark && a.uid === b.uid && pa === pb;
});

/* ------------------------------------------------------------------ */
/* METRIC 3D ICONS                                                     */
/* ------------------------------------------------------------------ */

export type MetricKind = "voltage" | "current" | "power" | "energy";

type MetricSceneProps = {
  kind: MetricKind;
  /** raw reading; only used to scale the visual (needle, glow, charge discs) */
  value: number | null | undefined;
  live: boolean;
  dark: boolean;
  size: number;
  uid: string;
};

export const METRIC_ACCENT: Record<MetricKind, string> = {
  voltage: BRAND_ORANGE,
  current: SKY_BLUE,
  power: GRID_GREEN,
  energy: VIOLET,
};

/** soft saturation so any magnitude maps to a sensible 0..1 level */
function levelOf(kind: MetricKind, v: number | null | undefined) {
  if (v === null || v === undefined || !Number.isFinite(v)) return 0;
  const a = Math.abs(v);
  if (kind === "voltage") return clamp01(a / 260);
  const ref = kind === "current" ? 5 : kind === "power" ? 600 : 1.5;
  return clamp01(1 - Math.exp(-a / ref));
}

function MetricSceneImpl({ kind, value, live, dark, size, uid }: MetricSceneProps) {
  const g = makeG(4.4, 32, 44);
  const { p, s } = g;
  const accent = METRIC_ACCENT[kind];
  const level = Math.max(levelOf(kind, value), 0.25);
  const pulse = usePulse(live, 1700);
  const glowOp = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  const hue = METRIC_ACCENT[kind];
  const plinth = dark ? shade(hue, -0.35) : shade(hue, 0.5);
  const body = hue;
  const [bx, by] = p(0, 0, 0.5);

  const base = (
    <G>
      <Ellipse cx={32} cy={55} rx={26} ry={6.5} fill="#000000" fillOpacity={dark ? 0.35 : 0.14} />
      <Box g={g} uid={uid} x={-3} y={-3} z={0} w={6} d={6} h={0.5} color={plinth} />
      <AnimatedEllipse cx={bx} cy={by - 1} rx={22} ry={12} fill={`url(#${uid}-glow)`} opacity={live ? glowOp : 0.7} />
    </G>
  );

  let art: React.ReactNode = null;

  if (kind === "voltage") {
    // battery cell with a gold band, silver cap and bolt decal
    const [cx, cb] = p(0, 0, 0.5);
    const ct = cb - 4.6 * s;
    art = (
      <G>
        <Cyl g={g} uid={uid} id="cell" x={0} y={0} z={0.5} r={1.75} h={4.6} color={body} />
        <Cyl g={g} uid={uid} id="band" x={0} y={0} z={0.5} r={1.78} h={1.5} color={shade(hue, -0.4)} />
        <Cyl g={g} uid={uid} id="cap" x={0} y={0} z={5.1} r={0.75} h={0.45} color="#CBD5E1" />
        <Polygon
          points={pts(BOLT.map(([u, v]) => [cx + (u - 0.5) * 9, ct + 13 + (0.5 - v) * 11] as P))}
          fill="#FFFFFF"
          fillOpacity={live ? 0.97 : 0.7}
        />
      </G>
    );
  } else if (kind === "power") {
    // gauge puck: bezel + arc scale + needle
    const z = 1.9;
    const r = 2.2;
    const trackPts = pts(ringPath(g, 0, 0, z, r, 135, 405));
    const fillPts = pts(ringPath(g, 0, 0, z, r, 135, 135 + 270 * Math.max(level, 0.02)));
    const needlePhi = 135 + 270 * level;
    const n1 = ringPt(g, 0, 0, z, 1.7, needlePhi);
    const c0 = p(0, 0, z);
    art = (
      <G>
        <Cyl g={g} uid={uid} id="puck" x={0} y={0} z={0.5} r={2.9} h={1.4} color={body} topColor="#0B1220" />
        <Polyline points={trackPts} stroke={shade(hue, -0.55)} strokeWidth={2.2} strokeLinecap="round" fill="none" />
        <Polyline points={fillPts} stroke={accent} strokeWidth={2.2} strokeLinecap="round" fill="none" />
        {[0, 1, 2, 3, 4, 5].map((i) => {
          const phi = 135 + (270 * i) / 5;
          const a = ringPt(g, 0, 0, z, 1.35, phi);
          const b = ringPt(g, 0, 0, z, 1.0, phi);
          return <Line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#64748B" strokeWidth={0.7} />;
        })}
        <Line x1={c0[0]} y1={c0[1]} x2={n1[0]} y2={n1[1]} stroke="#FFFFFF" strokeWidth={1.5} strokeLinecap="round" />
        <Circle cx={c0[0]} cy={c0[1]} r={2} fill={accent} stroke="#FFFFFF" strokeWidth={0.8} />
      </G>
    );
  } else if (kind === "current") {
    // conduit with glowing core and flowing charge carriers
    const z = 0.5;
    const orbs = [-2.3, 0, 2.3];
    art = (
      <G>
        <Box g={g} uid={uid} x={-3.2} y={-1.0} z={z} w={0.9} d={2} h={2.2} color={shade(hue, -0.4)} />
        <Box g={g} uid={uid} x={2.3} y={-1.0} z={z} w={0.9} d={2} h={2.2} color={shade(hue, -0.4)} />
        <Box g={g} uid={uid} x={-2.3} y={-0.55} z={z + 0.2} w={4.6} d={1.1} h={1.2} color={body} />
        <Polygon
          points={pts([p(-2.3, -0.2, z + 1.4), p(2.3, -0.2, z + 1.4), p(2.3, 0.2, z + 1.4), p(-2.3, 0.2, z + 1.4)])}
          fill="#FFFFFF"
          fillOpacity={live ? 0.95 : 0.5}
        />
        {orbs.map((ox, i) => {
          const [ocx, ocy] = p(ox, 0, z + 2.5 + (live ? level * 0.5 : 0));
          return (
            <G key={i}>
              <Circle cx={ocx} cy={ocy} r={5 + level * 1.5} fill={`url(#${uid}-glow)`} />
              <Circle cx={ocx} cy={ocy} r={2.3} fill={`url(#${uid}-orb)`} />
            </G>
          );
        })}
      </G>
    );
  } else {
    // energy: stack of charge discs, lit by level
    const lit = Math.max(1, Math.ceil(level * 3));
    const discs = [0, 1, 2];
    const topZ = 0.5 + 3 * 1.5;
    art = (
      <G>
        {discs.map((i) => {
          const on = i < lit;
          const z = 0.5 + i * 1.5;
          return (
            <G key={i}>
              <Cyl g={g} uid={uid} id={`d${i}`} x={0} y={0} z={z} r={2.5} h={1.15} color={on ? body : shade(hue, -0.35)} topColor={on ? shade(accent, 0.3) : shade(hue, -0.1)} />
              <Polyline
                points={pts(ringPath(g, 0, 0, z + 0.55, 2.52, 0, 360))}
                stroke={on ? accent : "#64748B"}
                strokeOpacity={on ? 0.95 : 0.4}
                strokeWidth={0.9}
                fill="none"
              />
            </G>
          );
        })}
        <Polygon
          points={pts(BOLT.map(([u, v]) => p((u - 0.5) * 2.2 - 0.0, (0.5 - v) * 2.2 + 0.0, topZ - 0.35 + 0.0)))}
          fill="#FFFFFF"
          fillOpacity={0.92}
        />
      </G>
    );
  }

  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <SharedDefs uid={uid} />
      <Defs>
        <GlowDef id={`${uid}-glow`} color={accent} peak={live ? 0.7 : 0.45} />
        <RadialGradient id={`${uid}-orb`} cx="40%" cy="35%" r="65%">
          <Stop offset="0" stopColor="#FFFFFF" />
          <Stop offset="1" stopColor={accent} />
        </RadialGradient>
      </Defs>
      {base}
      {art}
    </Svg>
  );
}

export const MetricScene3D = React.memo(MetricSceneImpl, (a, b) => {
  return (
    a.kind === b.kind &&
    a.live === b.live &&
    a.dark === b.dark &&
    a.size === b.size &&
    a.uid === b.uid &&
    Math.round(levelOf(a.kind, a.value) * 20) === Math.round(levelOf(b.kind, b.value) * 20)
  );
});


/* ------------------------------------------------------------------ */
/* POWER MODE ICON (single 3D object, sits left of the power card)     */
/* ------------------------------------------------------------------ */

type PowerModeIconProps = {
  mode: SceneMode;
  offline: boolean;
  batteryPct: number | null;
  dark: boolean;
  size?: number;
  uid?: string;
};

function PowerModeIcon3DImpl({ mode, offline, batteryPct, dark, size, uid = "pmi" }: PowerModeIconProps) {
  const g = makeG(4.4, 32, 44);
  const { p, s } = g;
  const live = !offline && mode !== "shutdown";
  const accent = mode === "shutdown" ? SHUTDOWN_RED : mode === "grid" ? GRID_GREEN : BRAND_ORANGE;
  const tone = offline ? IDLE_GREY : accent;
  const alarm = usePulse(offline, 900);
  const alarmOp = alarm.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] });
  const pulse = usePulse(live, 1700);
  const glowOp = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  const plinth = dark ? shade(tone, -0.35) : shade(tone, 0.5);
  const pct = batteryPct === null || !Number.isFinite(batteryPct) ? 0 : clamp01(batteryPct / 100) * 100;
  const [bx, by] = p(0, 0, 0.5);

  let art: React.ReactNode = null;

  if (mode === "grid") {
    const top = 0.5 + 2.2;
    art = (
      <G>
        <Box g={g} uid={uid} x={-1.8} y={-1.8} z={0.5} w={3.6} d={3.6} h={2.2} color={offline ? "#64748B" : shade(GRID_GREEN, -0.25)} />
        <Polygon
          points={pts([p(-1.8, 1.8, 1.1), p(1.8, 1.8, 1.1), p(1.8, 1.8, 1.55), p(-1.8, 1.8, 1.55)])}
          fill={tone}
          fillOpacity={live ? 0.95 : 0.5}
        />
        {[-1, 0, 1].map((k) => (
          <Cyl key={k} g={g} uid={uid} id={`i${k + 1}`} x={k * 1.0} y={-k * 1.0} z={top} r={0.38} h={1.7} color="#E2E8F0" topColor={tone} />
        ))}
      </G>
    );
  } else if (mode === "battery") {
    const top = 0.5 + 3.2;
    const cells = [0, 1, 2, 3].map((i) => {
      const x0 = 0.4 + i * 0.7;
      const frac = clamp01(pct / 25 - i);
      const full: [number, number][] = [[x0, 0], [x0 + 0.5, 0], [x0 + 0.5, 2.3], [x0, 2.3]];
      const fill: [number, number][] = [[x0, 0], [x0 + 0.5, 0], [x0 + 0.5, 2.3 * frac], [x0, 2.3 * frac]];
      return (
        <G key={i}>
          <Polygon points={facePts(g, -1.7, 1.7, 0.85, full)} fill="#0B1220" />
          {frac > 0 && <Polygon points={facePts(g, -1.7, 1.7, 0.85, fill)} fill={tone} fillOpacity={live ? 1 : 0.55} />}
        </G>
      );
    });
    art = (
      <G>
        <Box g={g} uid={uid} x={-1.7} y={-1.7} z={0.5} w={3.4} d={3.4} h={3.2} color={offline ? "#64748B" : shade(BRAND_ORANGE, -0.3)} />
        {cells}
        <Cyl g={g} uid={uid} id="t1" x={-0.7} y={0.7} z={top} r={0.34} h={0.4} color="#CBD5E1" />
        <Cyl g={g} uid={uid} id="t2" x={0.7} y={-0.7} z={top} r={0.34} h={0.4} color={tone} />
      </G>
    );
  } else {
    const z = 2.1;
    const ring = pts(ringPath(g, 0, 0, z, 1.5, 300, 600));
    const stem0 = ringPt(g, 0, 0, z, 0.2, 270);
    const stem1 = ringPt(g, 0, 0, z, 1.7, 270);
    art = (
      <G>
        <Cyl g={g} uid={uid} id="pk" x={0} y={0} z={0.5} r={2.6} h={1.6} color={offline ? "#64748B" : shade(SHUTDOWN_RED, -0.25)} topColor="#1A0B0B" />
        <Polyline points={ring} stroke={tone} strokeWidth={2.4} strokeLinecap="round" fill="none" />
        <Line x1={stem0[0]} y1={stem0[1]} x2={stem1[0]} y2={stem1[1]} stroke={tone} strokeWidth={2.4} strokeLinecap="round" />
      </G>
    );
  }

  return (
    <Svg width={size ?? "100%"} height={size ?? "100%"} viewBox="4 6 56 56" preserveAspectRatio="xMidYMid meet">
      <SharedDefs uid={uid} />
      <Defs>
        <GlowDef id={`${uid}-glow`} color={tone} peak={live ? 0.55 : 0.18} />
        <GlowDef id={`${uid}-alarm`} color={SHUTDOWN_RED} peak={0.8} />
      </Defs>
      <G opacity={offline ? 0.6 : 1}>
        <Ellipse cx={32} cy={55} rx={26} ry={6.5} fill="#000000" fillOpacity={dark ? 0.35 : 0.14} />
        <Box g={g} uid={uid} x={-3} y={-3} z={0} w={6} d={6} h={0.5} color={plinth} />
        <AnimatedEllipse cx={bx} cy={by - 4} rx={24} ry={16} fill={`url(#${uid}-glow)`} opacity={live ? glowOp : 0.25} />
        {art}
      </G>
    </Svg>
  );
}

export const PowerModeIcon3D = React.memo(PowerModeIcon3DImpl, (a, b) => {
  const pa = a.batteryPct === null ? null : Math.round(a.batteryPct);
  const pb = b.batteryPct === null ? null : Math.round(b.batteryPct);
  return a.mode === b.mode && a.offline === b.offline && a.dark === b.dark && a.size === b.size && a.uid === b.uid && pa === pb;
});


/* ------------------------------------------------------------------ */
/* GENERATION CHART (minimal, compact line chart)                      */
/* ------------------------------------------------------------------ */

type GenerationChartProps = {
  trend: number[];
  unit?: "Wh" | "kWh";
  accent: string;
  grid: string;
  muted: string;
  dark: boolean;
  progress: Animated.Value;
  uid?: string;
};

function fmtGeneration(vKwh: number, unit: "Wh" | "kWh") {
  const value = unit === "Wh" ? vKwh * 1000 : vKwh;
  const maximumFractionDigits =
    unit === "Wh" ? (value >= 100 ? 0 : 2) : value >= 10 ? 1 : value >= 1 ? 2 : 6;
  return `${new Intl.NumberFormat("en-US", {
    maximumFractionDigits,
  }).format(value)} ${unit}`;
}

function smoothPath(pts: P[], lo: number, hi: number) {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0][0]} ${pts[0][1]}`;
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const mn = Math.min(p1[1], p2[1]);
    const mx = Math.max(p1[1], p2[1]);
    const c1y = Math.min(mx, Math.max(mn, p1[1] + (p2[1] - p0[1]) / 6));
    const c2y = Math.min(mx, Math.max(mn, p2[1] - (p3[1] - p1[1]) / 6));
    d += ` C${c1x.toFixed(1)} ${Math.min(hi, Math.max(lo, c1y)).toFixed(1)} ${c2x.toFixed(1)} ${Math.min(hi, Math.max(lo, c2y)).toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

/** Chart viewBox size, exported so the card can match its aspect ratio. */
export const GENERATION_CHART_W = 320;
export const GENERATION_CHART_H = 84;

function GenerationChartImpl({ trend, unit = "kWh", accent, grid, muted, dark, progress, uid = "gen" }: GenerationChartProps) {
  const W = GENERATION_CHART_W;
  const H = GENERATION_CHART_H;
  const x0 = 6;
  const x1 = W - 6;
  const yTop = 16;
  const yBase = H - 6;
  const n = trend.length;
  const max = Math.max(...trend, 0);
  const pts: P[] = trend.map((v, i) => [
    n > 1 ? x0 + ((x1 - x0) * i) / (n - 1) : (x0 + x1) / 2,
    max > 0 ? yBase - (Math.max(v, 0) / max) * (yBase - yTop) : yBase,
  ]);
  const line = n ? smoothPath(pts, yTop, yBase) : `M${x0} ${yBase} L${x1} ${yBase}`;
  const area = n ? `${line} L${pts[n - 1][0]} ${yBase} L${pts[0][0]} ${yBase} Z` : "";
  const peakIdx = max > 0 ? trend.indexOf(max) : -1;
  const last = n ? pts[n - 1] : ([x1, yBase] as P);
  const dotFill = dark ? "#0F172A" : "#FFFFFF";
  const fade = progress.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 0, 1] });
  const dash = progress.interpolate({ inputRange: [0, 1], outputRange: [700, 0] });

  // peak label sits above the peak, nudged inward near the edges
  const peak = peakIdx >= 0 ? pts[peakIdx] : null;
  const peakAnchor = peak ? (peak[0] < 36 ? "start" : peak[0] > W - 36 ? "end" : "middle") : "middle";
  const peakX = peak ? (peakAnchor === "start" ? peak[0] - 3 : peakAnchor === "end" ? peak[0] + 3 : peak[0]) : 0;

  return (
    <Svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%">
      <Defs>
        <LinearGradient id={`${uid}-area`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={accent} stopOpacity={dark ? 0.22 : 0.16} />
          <Stop offset="1" stopColor={accent} stopOpacity={0} />
        </LinearGradient>
      </Defs>

      {/* single baseline */}
      <Line x1={0} y1={yBase} x2={W} y2={yBase} stroke={grid} strokeWidth={0.8} />

      {/* soft area + thin line */}
      {n > 1 && <AnimatedPath d={area} fill={`url(#${uid}-area)`} opacity={fade} />}
      <AnimatedPath
        d={line}
        fill="none"
        stroke={accent}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray="700"
        strokeDashoffset={dash}
      />

      {/* peak: small dot + plain value */}
      {peak && peakIdx !== n - 1 && (
        <G>
          <Circle cx={peak[0]} cy={peak[1]} r={2.4} fill={dotFill} stroke={accent} strokeWidth={1.4} />
          <SvgText x={peakX} y={peak[1] - 7} fill={muted} fontSize={7} fontWeight="600" textAnchor={peakAnchor}>
            {fmtGeneration(max, unit)}
          </SvgText>
        </G>
      )}

      {/* current value marker */}
      {n > 0 && (
        <G>
          <Circle cx={last[0]} cy={last[1]} r={5.5} fill={accent} fillOpacity={0.16} />
          <Circle cx={last[0]} cy={last[1]} r={3} fill={accent} />
        </G>
      )}
    </Svg>
  );
}

export const GenerationChart = React.memo(GenerationChartImpl);