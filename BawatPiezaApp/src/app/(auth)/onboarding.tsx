import React, { useEffect, useRef, useState } from "react";
import {
  Dimensions,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import Animated, {
  type SharedValue,
  Extrapolation,
  Easing,
  interpolate,
  interpolateColor,
  useAnimatedProps,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { brand, useBrandFonts } from "../../components/brand-fonts";
import { AnimatedPressable, scale } from "../../components/glass-ui";

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get("window");

/** Own "fill parent" style: StyleSheet.absoluteFill(Object) is removed in newer React Native. */
const FILL = {
  position: "absolute" as const,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
};

/** The 3D scene sits in the top part; the copy sits directly on the light screen. */
const HERO_H = SCREEN_H * 0.54;

/** Gap between the hero and the copy block (negative = tucks up under the hero). */
const COPY_OVERLAP = -4;

/** Headline font. Swap to brand.script to get the old handwritten look back. */
const TITLE_FONT = brand.extrabold;

/** 3D scenes are authored on a 360x400 canvas and scaled to fit the hero. */
const SCENE_H = Math.min(HERO_H * 0.97, (SCREEN_W * 400) / 360);
const SCENE_W = (SCENE_H * 360) / 400;
const K = SCENE_W / 360; // scene units -> screen px

const ONBOARDING_SEEN_KEY = "bawatpieza.onboarding.seen";

/* ------------------------------ brand tokens ------------------------------ */
const ACCENT = "#F97316";
const INK = "#0A2A4A";
/** Muted navy: body text, button, icons. */
const MUTED = "rgba(10, 42, 74, 0.60)";
const BUTTON = INK;
const LINE = "rgba(10, 42, 74, 0.14)";

/* --------------------------------- slides --------------------------------- */

interface SlideDef {
  /** Pill in the top-left corner. */
  badge: string;
  /** Small label above the headline. */
  eyebrow: string;
  title: string;
  body: string;
  visual: "tile" | "dynamo" | "power";
}

const SLIDES: SlideDef[] = [
  {
    badge: "Get started",
    eyebrow: "Smart floor tile",
    title: "Welcome to BawatPieza",
    body: "Every pieza, accounted for. A smart floor tile that feels every step across your zones.",
    visual: "tile",
  },
  {
    badge: "How it works",
    eyebrow: "Inside the tile",
    title: "The dynamo inside",
    body: "Each step presses the springs and spins a gear. A tiny dynamo turns that motion into electricity.",
    visual: "dynamo",
  },
  {
    badge: "The result",
    eyebrow: "Clean energy",
    title: "Steps into power",
    body: "Every step becomes clean electricity, and AI turns your data into clear answers for every piece of your work.",
    visual: "power",
  },
];

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedPolygon = Animated.createAnimatedComponent(Polygon);

/* ============================ 3D / ISOMETRIC KIT =========================== */

type Pt = [number, number];
const OX = 180;

/** Isometric projection of (x, y, z) into the 360x400 scene. */
const iso = (x: number, y: number, z: number, oy: number): Pt => [
  OX + (x - y) * 0.866,
  oy + (x + y) * 0.5 - z,
];
const pts = (a: Pt[]) => a.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");

interface Faces {
  t: string;
  l: string;
  r: string;
}
const grad = (n: string): Faces => ({
  t: `url(#${n}T)`,
  l: `url(#${n}L)`,
  r: `url(#${n}R)`,
});
const MAT = {
  slate: grad("sl"),
  ink: grad("ink"),
  cream: grad("cr"),
  steel: grad("st"),
  plat: grad("pl"),
};

/** A shaded isometric box: left face, right face, lit top face. */
function Box({
  x,
  y,
  z,
  w,
  d,
  h,
  oy,
  c,
}: {
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  oy: number;
  c: Faces;
}) {
  const top = [iso(x, y, z + h, oy), iso(x + w, y, z + h, oy), iso(x + w, y + d, z + h, oy), iso(x, y + d, z + h, oy)];
  const left = [iso(x, y + d, z, oy), iso(x + w, y + d, z, oy), iso(x + w, y + d, z + h, oy), iso(x, y + d, z + h, oy)];
  const right = [iso(x + w, y, z, oy), iso(x + w, y + d, z, oy), iso(x + w, y + d, z + h, oy), iso(x + w, y, z + h, oy)];
  return (
    <G>
      <Polygon points={pts(left)} fill={c.l} />
      <Polygon points={pts(right)} fill={c.r} />
      <Polygon
        points={pts(top)}
        fill={c.t}
        stroke="rgba(255,255,255,0.22)"
        strokeWidth={0.8}
        strokeLinejoin="round"
      />
    </G>
  );
}

const lin = (id: string, a: string, b: string, x2 = 0, y2 = 1) => (
  <LinearGradient id={id} x1="0" y1="0" x2={x2} y2={y2}>
    <Stop offset="0" stopColor={a} />
    <Stop offset="1" stopColor={b} />
  </LinearGradient>
);

/** Every material gradient used by the scenes. */
function Defs3D() {
  return (
    <Defs>
      {lin("slT", "#8B94A1", "#444B55", 1, 1)}
      {lin("slL", "#323A43", "#1B2026")}
      {lin("slR", "#232A31", "#12161B")}
      {lin("inkT", "#3A414B", "#232930", 1, 1)}
      {lin("inkL", "#2A3038", "#14181D")}
      {lin("inkR", "#1D2228", "#0D1014")}
      {lin("crT", "#F1ECE0", "#D6CFBF", 1, 1)}
      {lin("crL", "#C4BCAA", "#A79F8D")}
      {lin("crR", "#D9D2C1", "#B9B1A0")}
      {lin("stT", "#E8EDF3", "#B3BCC8", 1, 1)}
      {lin("stL", "#9CA5B1", "#6E7782")}
      {lin("stR", "#828B97", "#565E69")}
      {lin("steelH", "#6B7480", "#F1F4F8", 1, 0)}
      {lin("copSide", "#B45A22", "#7C3A12", 1, 0)}
      {lin("sheen", "#FFFFFF", "#FFFFFF", 1, 1)}
      {lin("plT", "#FFF9EE", "#EBDCC4", 1, 1)}
      {lin("plL", "#DCCDB3", "#C2B196")}
      {lin("plR", "#E9DBC3", "#CFBEA3")}
      <LinearGradient id="cylBody" x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0" stopColor="#12161B" />
        <Stop offset="0.28" stopColor="#58636F" />
        <Stop offset="0.55" stopColor="#2A3038" />
        <Stop offset="1" stopColor="#0B0E11" />
      </LinearGradient>
      <LinearGradient id="cylSteel" x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0" stopColor="#6B7480" />
        <Stop offset="0.3" stopColor="#F4F7FA" />
        <Stop offset="0.62" stopColor="#AEB6C2" />
        <Stop offset="1" stopColor="#4B535E" />
      </LinearGradient>
      <LinearGradient id="cylBand" x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0" stopColor="#9A3412" />
        <Stop offset="0.3" stopColor="#FDA25A" />
        <Stop offset="0.6" stopColor="#EA6A12" />
        <Stop offset="1" stopColor="#7C2D0C" />
      </LinearGradient>
      <LinearGradient id="cylCream" x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0" stopColor="#B7AE9B" />
        <Stop offset="0.3" stopColor="#F6F1E6" />
        <Stop offset="0.65" stopColor="#D3CBB9" />
        <Stop offset="1" stopColor="#9E9582" />
      </LinearGradient>
      <RadialGradient id="glass" cx="38%" cy="32%" r="75%">
        <Stop offset="0" stopColor="#FFFDF2" stopOpacity="0.95" />
        <Stop offset="0.5" stopColor="#FDE68A" stopOpacity="0.92" />
        <Stop offset="1" stopColor="#F59E0B" stopOpacity="0.85" />
      </RadialGradient>
      <RadialGradient id="bulbCore" cx="50%" cy="50%" r="50%">
        <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.95" />
        <Stop offset="0.45" stopColor="#FEF08A" stopOpacity="0.75" />
        <Stop offset="1" stopColor="#FDBA74" stopOpacity="0" />
      </RadialGradient>
      <RadialGradient id="pool" cx="50%" cy="50%" r="50%">
        <Stop offset="0" stopColor="#FB923C" stopOpacity="0.45" />
        <Stop offset="0.55" stopColor="#FDBA74" stopOpacity="0.2" />
        <Stop offset="1" stopColor="#FDBA74" stopOpacity="0" />
      </RadialGradient>
      <RadialGradient id="plShadow" cx="50%" cy="50%" r="50%">
        <Stop offset="0" stopColor="#0A2A4A" stopOpacity="0.32" />
        <Stop offset="1" stopColor="#0A2A4A" stopOpacity="0" />
      </RadialGradient>
      <LinearGradient id="batt" x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0" stopColor="#1B2026" />
        <Stop offset="0.35" stopColor="#4A525D" />
        <Stop offset="1" stopColor="#12161B" />
      </LinearGradient>
      <LinearGradient id="battBand" x1="0" y1="0" x2="1" y2="0">
        <Stop offset="0" stopColor="#C2410C" />
        <Stop offset="0.4" stopColor="#FB923C" />
        <Stop offset="1" stopColor="#9A3412" />
      </LinearGradient>
      <RadialGradient id="copTop" cx="40%" cy="35%" r="75%">
        <Stop offset="0" stopColor="#FDBA74" />
        <Stop offset="0.55" stopColor="#E0762E" />
        <Stop offset="1" stopColor="#B5531B" />
      </RadialGradient>
      <RadialGradient id="chrome" cx="35%" cy="30%" r="75%">
        <Stop offset="0" stopColor="#FFFFFF" />
        <Stop offset="0.5" stopColor="#AEB6C2" />
        <Stop offset="1" stopColor="#4B535E" />
      </RadialGradient>
      <RadialGradient id="shadow" cx="50%" cy="50%" r="50%">
        <Stop offset="0" stopColor="#000" stopOpacity="0.5" />
        <Stop offset="1" stopColor="#000" stopOpacity="0" />
      </RadialGradient>
      <RadialGradient id="glow" cx="50%" cy="50%" r="50%">
        <Stop offset="0" stopColor="#FEF08A" stopOpacity="0.95" />
        <Stop offset="0.4" stopColor="#FDBA74" stopOpacity="0.5" />
        <Stop offset="1" stopColor="#FB923C" stopOpacity="0" />
      </RadialGradient>
      <RadialGradient id="bulb" cx="38%" cy="32%" r="75%">
        <Stop offset="0" stopColor="#FFFBEB" />
        <Stop offset="0.45" stopColor="#FDE047" />
        <Stop offset="1" stopColor="#F59E0B" />
      </RadialGradient>
    </Defs>
  );
}

/** One scene-sized SVG layer that can be animated on its own. */
function Layer({
  style,
  children,
}: {
  style?: any;
  children: React.ReactNode;
}) {
  return (
    <Animated.View pointerEvents="none" style={[FILL, style]}>
      <Svg width="100%" height="100%" viewBox="0 0 360 400">
        <Defs3D />
        {children}
      </Svg>
    </Animated.View>
  );
}

function useLoop(duration: number) {
  const v = useSharedValue(0);
  useEffect(() => {
    v.value = withRepeat(
      withSequence(
        withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
    );
  }, [v, duration]);
  return v;
}

/** A footstep: the tile presses down while a ripple leaves it. 1.8s cycle. */
function usePressCycle() {
  const press = useSharedValue(0);
  const ring = useSharedValue(0);
  useEffect(() => {
    press.value = withRepeat(
      withSequence(
        withDelay(500, withTiming(1, { duration: 150 })),
        withTiming(0, { duration: 350 }),
        withDelay(800, withTiming(0, { duration: 0 })),
      ),
      -1,
    );
    ring.value = withRepeat(
      withSequence(
        withDelay(550, withTiming(1, { duration: 1000, easing: Easing.out(Easing.quad) })),
        withDelay(250, withTiming(0, { duration: 0 })),
      ),
      -1,
    );
  }, [press, ring]);
  return { press, ring };
}

/** Ground ripple, squashed to sit flat on the isometric floor. */
function StepRing({
  ring,
  cx,
  cy,
  size,
}: {
  ring: SharedValue<number>;
  cx: number;
  cy: number;
  size: number;
}) {
  const s = useAnimatedStyle(() => ({
    opacity: (1 - ring.value) * 0.85,
    transform: [{ scale: interpolate(ring.value, [0, 1], [0.5, 1.5]) }],
  }));
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: (cx - size / 2) * K,
        top: (cy - size / 2) * K,
        width: size * K,
        height: size * K,
        transform: [{ scaleY: 0.5 }],
      }}
    >
      <Animated.View
        style={[
          {
            flex: 1,
            borderRadius: size * K,
            borderWidth: 3,
            borderColor: "rgba(249,115,22,0.85)",
          },
          s,
        ]}
      />
    </View>
  );
}

/* ------------------------------ hero backdrop ----------------------------- */

function ScreenBackdrop() {
  return (
    <>
      <Svg
        style={FILL}
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id="bg" x1="0" y1="0" x2="0.6" y2="1">
            <Stop offset="0" stopColor="#FFFFFF" />
            <Stop offset="0.55" stopColor="#FFF8F1" />
            <Stop offset="1" stopColor="#FFEBD6" />
          </LinearGradient>
          <RadialGradient id="spot" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#FDBA74" stopOpacity="0.38" />
            <Stop offset="1" stopColor="#FDBA74" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#bg)" />
        <Ellipse cx="50" cy="26" rx="62" ry="30" fill="url(#spot)" />
      </Svg>
      <Text style={st.watermark} numberOfLines={1} adjustsFontSizeToFit>
        BAWATPIEZA
      </Text>
    </>
  );
}

/* ===================== SCENE 1: THE TILE (isometric 3D) ==================== */

function TileArt({ oy }: { oy: number }) {
  const lidZ = 56; // top of lid
  const p = (x: number, y: number) => iso(x, y, lidZ, oy);
  return (
    <G>
      {/* body */}
      <Box x={10} y={10} z={0} w={130} d={130} h={34} oy={oy} c={MAT.ink} />
      {/* studs on the front-left face */}
      {[45, 100].map((x) => {
        const [sx, sy] = iso(x, 140, 17, oy);
        return (
          <G key={x}>
            <Ellipse cx={sx} cy={sy + 1.5} rx={5.5} ry={6} fill="rgba(0,0,0,0.4)" />
            <Ellipse cx={sx} cy={sy} rx={4.8} ry={5.4} fill="url(#chrome)" />
          </G>
        );
      })}
      {/* lip */}
      <Box x={4} y={4} z={34} w={142} d={142} h={9} oy={oy} c={MAT.ink} />
      {/* lid */}
      <Box x={8} y={8} z={43} w={134} d={134} h={13} oy={oy} c={MAT.slate} />
      {/* sheen + inset line on the lid */}
      <Polygon points={pts([p(8, 8), p(80, 8), p(8, 80)])} fill="#FFFFFF" opacity={0.09} />
      <Polygon points={pts([p(60, 8), p(100, 8), p(8, 100), p(8, 60)])} fill="#FFFFFF" opacity={0.05} />
      <Polygon
        points={pts([p(22, 22), p(128, 22), p(128, 128), p(22, 128)])}
        fill="none"
        stroke="rgba(255,255,255,0.1)"
        strokeWidth={1}
      />
      {/* ember */}
      <Ellipse cx={p(75, 75)[0]} cy={p(75, 75)[1]} rx={9} ry={5} fill="#FB923C" opacity={0.25} />
      <Ellipse cx={p(75, 75)[0]} cy={p(75, 75)[1]} rx={3.2} ry={1.9} fill="#FDBA74" />
    </G>
  );
}

function TileScene() {
  const { press, ring } = usePressCycle();
  const float = useLoop(1500);

  const tile = useAnimatedStyle(() => ({
    transform: [{ translateY: (press.value * 8 + (float.value - 0.5) * 3) * K }],
  }));
  const badge = useAnimatedStyle(() => ({
    opacity: interpolate(ring.value, [0, 0.15, 0.7, 1], [0, 1, 1, 0]),
    transform: [
      { translateY: interpolate(ring.value, [0, 1], [16, -12]) * K },
      { scale: interpolate(ring.value, [0, 0.15], [0.6, 1], Extrapolation.CLAMP) },
    ],
  }));

  return (
    <View style={[st.scene, { transform: [{ translateY: 14 * K }] }]}>
      <Layer>
        <Ellipse cx={180} cy={292} rx={150} ry={50} fill="url(#shadow)" />
      </Layer>
      <StepRing ring={ring} cx={180} cy={290} size={230} />
      <Layer style={tile}>
        <TileArt oy={190} />
      </Layer>
      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            left: 250 * K,
            top: 64 * K,
            width: 46 * K,
            height: 46 * K,
            borderRadius: 23 * K,
            backgroundColor: "#FFFFFF",
            alignItems: "center",
            justifyContent: "center",
            shadowColor: "#000",
            shadowOpacity: 0.25,
            shadowRadius: 10,
            shadowOffset: { width: 0, height: 5 },
            elevation: 6,
          },
          badge,
        ]}
      >
        <Ionicons name="flash" size={24 * K} color={ACCENT} />
      </Animated.View>
    </View>
  );
}

/* ================== SCENE 2: EXPLODED DYNAMO (animated) ==================== */

function gearPoints(teeth = 14, ro = 46, ri = 37) {
  const s = (Math.PI * 2) / teeth;
  const out: string[] = [];
  const at = (r: number, a: number) => `${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`;
  for (let i = 0; i < teeth; i++) {
    const a = i * s;
    out.push(at(ri, a), at(ro, a + s * 0.12), at(ro, a + s * 0.38), at(ri, a + s * 0.5));
  }
  return out.join(" ");
}
const GEAR_POINTS = gearPoints();

function GearSvg({ dark }: { dark?: boolean }) {
  return (
    <Svg width="100%" height="100%" viewBox="-50 -50 100 100">
      <Defs>
        <RadialGradient id="gearG" cx="35%" cy="30%" r="80%">
          <Stop offset="0" stopColor={dark ? "#4B535E" : "#F1F4F8"} />
          <Stop offset="1" stopColor={dark ? "#1F252C" : "#7B8490"} />
        </RadialGradient>
      </Defs>
      <Polygon points={GEAR_POINTS} fill="url(#gearG)" stroke={dark ? "#14181D" : "#4B5563"} strokeWidth={1.2} />
      {!dark && (
        <>
          <Circle r={27} fill="none" stroke="rgba(0,0,0,0.25)" strokeWidth={2} />
          <Circle r={13} fill="#2B323A" />
          <Circle r={7} fill="#AEB6C2" />
          {[0, 60, 120, 180, 240, 300].map((a) => (
            <Rect key={a} x={-1.5} y={-26} width={3} height={13} fill="rgba(0,0,0,0.3)" rotation={a} />
          ))}
        </>
      )}
    </Svg>
  );
}

function Disc({ cx, cy, rx }: { cx: number; cy: number; rx: number }) {
  const ry = rx * 0.5;
  return (
    <G>
      <Ellipse cx={cx} cy={cy + 6} rx={rx} ry={ry} fill="#6B300F" />
      <Rect x={cx - rx} y={cy} width={rx * 2} height={6} fill="url(#copSide)" />
      <Ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="url(#copTop)" />
      <Ellipse cx={cx} cy={cy} rx={rx * 0.28} ry={ry * 0.28} fill="rgba(90,40,10,0.55)" />
    </G>
  );
}

function Coil({ x, y, oy }: { x: number; y: number; oy: number }) {
  const rings = Array.from({ length: 9 }, (_, i) => 52 + i * 9.5);
  const [bx, by] = iso(x, y, 50, oy);
  return (
    <G>
      <Ellipse cx={bx} cy={by + 2} rx={12} ry={6} fill="#14181D" />
      {rings.map((z) => {
        const [cx, cy] = iso(x, y, z, oy);
        return (
          <G key={z}>
            <Ellipse cx={cx} cy={cy} rx={10} ry={5} fill="none" stroke="#5B6470" strokeWidth={4} />
            <Ellipse cx={cx} cy={cy - 0.8} rx={10} ry={5} fill="none" stroke="#DCE1E8" strokeWidth={1.8} />
          </G>
        );
      })}
    </G>
  );
}

/** One floating layer of the exploded assembly. */
function ExLayer({
  explode,
  float,
  delta,
  phase,
  fade,
  children,
}: {
  explode: SharedValue<number>;
  float: SharedValue<number>;
  delta: number;
  phase: number;
  fade?: boolean;
  children: React.ReactNode;
}) {
  const s = useAnimatedStyle(() => ({
    opacity: fade ? interpolate(explode.value, [0.2, 0.9], [0, 1], Extrapolation.CLAMP) : 1,
    transform: [
      { translateY: ((1 - explode.value) * delta + (float.value - 0.5) * 7 * phase) * K },
    ],
  }));
  return <Layer style={s}>{children}</Layer>;
}

function Tag({
  text,
  top,
  side,
  x,
}: {
  text: string;
  top: number;
  side?: "l" | "r";
  /** Left offset in scene units; overrides `side`. */
  x?: number;
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        st.tag,
        { top: top * K },
        x !== undefined
          ? { left: x * K }
          : side === "l"
            ? { left: 2 * K }
            : { right: 2 * K },
      ]}
    >
      <View style={st.tagDot} />
      <Text style={st.tagText}>{text}</Text>
    </View>
  );
}

function DynamoScene({ isActive }: { isActive: boolean }) {
  const OY = 215;
  const explode = useSharedValue(0);
  const float = useLoop(1700);
  const spin = useSharedValue(0);

  useEffect(() => {
    explode.value = isActive
      ? withDelay(150, withSpring(1, { damping: 13, stiffness: 80 }))
      : withTiming(0, { duration: 250 });
  }, [isActive, explode]);

  useEffect(() => {
    spin.value = withRepeat(withTiming(360, { duration: 5200, easing: Easing.linear }), -1);
  }, [spin]);

  const spinStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));
  const labels = useAnimatedStyle(() => ({
    opacity: interpolate(explode.value, [0.7, 1], [0, 1], Extrapolation.CLAMP),
  }));

  const gearC = iso(80, 80, 100, OY);
  const GEAR = 96;
  const shaftTop = iso(80, 80, 150, OY);
  const shaftBot = iso(80, 80, 50, OY);

  const discs: [number, number, number][] = [
    [30, 70, 17],
    [118, 38, 15],
    [52, 118, 18],
    [122, 110, 21],
    [92, 22, 13],
  ];

  return (
    <View style={st.scene}>
      {/* ground glow + shadow */}
      <Layer>
        <Ellipse cx={180} cy={318} rx={150} ry={40} fill="url(#shadow)" />
      </Layer>

      {/* base plate */}
      <ExLayer explode={explode} float={float} delta={0} phase={0.4}>
        <Box x={10} y={10} z={0} w={140} d={140} h={6} oy={OY} c={MAT.cream} />
      </ExLayer>

      {/* black frame with rack + gear housing */}
      <ExLayer explode={explode} float={float} delta={28} phase={0.7}>
        <Box x={14} y={14} z={34} w={132} d={132} h={16} oy={OY} c={MAT.ink} />
        <Polygon
          points={pts([iso(28, 28, 50, OY), iso(132, 28, 50, OY), iso(132, 132, 50, OY), iso(28, 132, 50, OY)])}
          fill="#3B434D"
        />
        <Box x={30} y={108} z={50} w={100} d={5} h={4} oy={OY} c={MAT.steel} />
        <Box x={108} y={30} z={50} w={5} d={100} h={4} oy={OY} c={MAT.steel} />
        <Box x={60} y={60} z={50} w={40} d={40} h={10} oy={OY} c={MAT.ink} />
      </ExLayer>

      {/* springs + shaft */}
      <ExLayer explode={explode} float={float} delta={46} phase={0.9} fade>
        <Rect
          x={shaftTop[0] - 6}
          y={shaftTop[1]}
          width={12}
          height={shaftBot[1] - shaftTop[1]}
          fill="url(#steelH)"
        />
        <Ellipse cx={shaftTop[0]} cy={shaftTop[1]} rx={6} ry={3} fill="#E5EAF0" />
        {[
          [35, 35],
          [125, 35],
          [35, 125],
          [125, 125],
        ].map(([x, y]) => (
          <Coil key={`${x}-${y}`} x={x} y={y} oy={OY} />
        ))}
      </ExLayer>

      {/* copper discs + spinning gear */}
      <ExLayer explode={explode} float={float} delta={80} phase={1.1}>
        <Ellipse cx={gearC[0]} cy={gearC[1] + 10} rx={54} ry={27} fill="rgba(0,0,0,0.28)" />
        {discs.map(([x, y, rx]) => {
          const [dx, dy] = iso(x, y, 104, OY);
          return <Disc key={`${x}-${y}`} cx={dx} cy={dy} rx={rx} />;
        })}
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: (gearC[0] - GEAR / 2) * K,
            top: (gearC[1] - GEAR / 2) * K,
            width: GEAR * K,
            height: GEAR * K,
            transform: [{ scaleY: 0.5 }],
          }}
        >
          <Animated.View style={[FILL, { transform: [{ translateY: 7 * K }] }, spinStyle]}>
            <GearSvg dark />
          </Animated.View>
          <Animated.View style={[FILL, spinStyle]}>
            <GearSvg />
          </Animated.View>
        </View>
      </ExLayer>

      {/* upper stack */}
      <ExLayer explode={explode} float={float} delta={102} phase={1.2}>
        <Box x={10} y={10} z={128} w={140} d={140} h={5} oy={OY} c={MAT.cream} />
      </ExLayer>
      <ExLayer explode={explode} float={float} delta={111} phase={1.35}>
        <Box x={12} y={12} z={142} w={136} d={136} h={14} oy={OY} c={MAT.ink} />
      </ExLayer>
      <ExLayer explode={explode} float={float} delta={117} phase={1.5}>
        <Box x={10} y={10} z={160} w={140} d={140} h={5} oy={OY} c={MAT.cream} />
      </ExLayer>
      <ExLayer explode={explode} float={float} delta={122} phase={1.65}>
        <Box x={8} y={8} z={170} w={144} d={144} h={9} oy={OY} c={MAT.slate} />
      </ExLayer>

      <Animated.View pointerEvents="none" style={[FILL, labels]}>
        <Tag text="Top plate" top={104} side="l" />
        <Tag text="Springs" top={222} side="l" />
        <Tag text="Base" top={294} side="l" />
        <Tag text="Copper & gear" top={186} side="r" />
        <Tag text="Dynamo" top={250} side="r" />
      </Animated.View>
    </View>
  );
}

/* =============== SCENE 3: STEPS BECOME ELECTRICITY (power) ================= */

/**
 * A small isometric diorama: tile -> battery -> bulb on one plinth, built from
 * the same iso() kit as the other scenes. Objects are spread along one line (x = AXIS)
 * so the energy reads as a diagonal climbing from the front-left to the back-right.
 */
const PW = 184; // plinth width and depth
const PZ = 12; // plinth top height
const POY = 147; // scene y of the world origin
const AXIS = 92; // x line all three objects sit on
const TILE_Y = 150;
const BATT_Y = 88;
const BULB_Y = 26;
/** The three objects are drawn at base size and scaled up around their base point. */
const OBJ_S = 1.18;
const scaleAbout = (cx: number, cy: number, s: number) =>
  `translate(${cx} ${cy}) scale(${s}) translate(${-cx} ${-cy})`;
const TILE_S = 44; // tile footprint
/** A true isometric circle becomes an ellipse with these radius ratios. */
const ERX = 1.2247;
const ERY = 0.7071;

/** Point on the plinth top (or z above it). */
const wp = (x: number, y: number, z = PZ): Pt => iso(x, y, z, POY);

/** Vertical cylinder in the iso view. (cx, cy) is the centre of its base circle. */
function Cyl({
  cx,
  cy,
  r,
  h,
  body,
  top,
  stroke = "rgba(0,0,0,0.3)",
}: {
  cx: number;
  cy: number;
  r: number;
  h: number;
  body: string;
  top: string;
  stroke?: string;
}) {
  const rx = r * ERX;
  const ry = r * ERY;
  return (
    <G>
      <Path
        d={`M${cx - rx},${cy - h} L${cx - rx},${cy} A${rx},${ry} 0 0 0 ${cx + rx},${cy} L${cx + rx},${cy - h} Z`}
        fill={body}
      />
      <Ellipse cx={cx} cy={cy - h} rx={rx} ry={ry} fill={top} stroke={stroke} strokeWidth={0.8} />
    </G>
  );
}

/** Floor cable as a cubic curve through four plinth points (x, y), lying just above the floor. */
function cablePath(p: [number, number][]) {
  const [a, b, c, d] = p.map(([x, y]) => wp(x, y, PZ + 2));
  return `M${a[0]},${a[1]} C${b[0]},${b[1]} ${c[0]},${c[1]} ${d[0]},${d[1]}`;
}
/** Both cables leave through the side of an object and bend around it, so none is hidden behind a body. */
const CABLE_1 = cablePath([
  [110, TILE_Y],
  [142, TILE_Y],
  [138, BATT_Y + 14],
  [100, BATT_Y + 6],
]);
const CABLE_2 = cablePath([
  [100, BATT_Y - 4],
  [132, BATT_Y - 4],
  [130, BULB_Y + 8],
  [98, BULB_Y + 6],
]);

/** A rubber cable with glowing energy dots that flow from its first point to its last. */
function EnergyCable({ d, flow }: { d: string; flow: SharedValue<number> }) {
  const props = useAnimatedProps(() => ({ strokeDashoffset: -flow.value * 14 }));
  return (
    <G>
      <G transform="translate(1.5 2.8)">
        <Path d={d} stroke="rgba(10,42,74,0.28)" strokeWidth={6} strokeLinecap="round" fill="none" />
      </G>
      <Path d={d} stroke="#2B323A" strokeWidth={4.4} strokeLinecap="round" fill="none" />
      <G transform="translate(-0.6 -1)">
        <Path d={d} stroke="rgba(255,255,255,0.3)" strokeWidth={1.4} strokeLinecap="round" fill="none" />
      </G>
      <AnimatedPath
        d={d}
        stroke="#FB923C"
        strokeWidth={7}
        strokeLinecap="round"
        strokeDasharray="0.1 14"
        strokeOpacity={0.35}
        fill="none"
        animatedProps={props}
      />
      <AnimatedPath
        d={d}
        stroke="#FEF08A"
        strokeWidth={3.4}
        strokeLinecap="round"
        strokeDasharray="0.1 14"
        fill="none"
        animatedProps={props}
      />
    </G>
  );
}

/** One LED on the battery that lights up as it charges. */
function Led({ pts: p, i, charge }: { pts: string; i: number; charge: SharedValue<number> }) {
  const props = useAnimatedProps(() => {
    const a = i * 0.28;
    return { fillOpacity: interpolate(charge.value, [a, a + 0.12], [0.15, 1], Extrapolation.CLAMP) };
  });
  return <AnimatedPolygon points={p} fill="#FDE047" animatedProps={props} />;
}

const rectPts = (x: number, y: number, w: number, h: number) =>
  `${x},${y} ${x + w},${y} ${x + w},${y + h} ${x},${y + h}`;

/** The cream plinth everything stands on: soft shadow, grid, brand inlay, sheen. */
function Plinth() {
  const g = (k: number) => (PW * k) / 6;
  const lines = [1, 2, 3, 4, 5].flatMap((k) => [
    [wp(g(k), 0), wp(g(k), PW)],
    [wp(0, g(k)), wp(PW, g(k))],
  ]);
  const inset = 9;
  const frontL = wp(0, PW);
  const corner = wp(PW, PW);
  const frontR = wp(PW, 0);
  return (
    <G>
      <Ellipse cx={OX} cy={wp(PW, PW, 0)[1] + 4} rx={150} ry={30} fill="url(#plShadow)" opacity={0.75} />
      <Box x={0} y={0} z={0} w={PW} d={PW} h={PZ} oy={POY} c={MAT.plat} />
      {/* orange inlay along the two front faces */}
      <Polygon points={pts([wp(0, PW, 3), wp(PW, PW, 3), wp(PW, PW, 5.4), wp(0, PW, 5.4)])} fill="#F97316" />
      <Polygon points={pts([wp(PW, 0, 3), wp(PW, PW, 3), wp(PW, PW, 5.4), wp(PW, 0, 5.4)])} fill="#EA6A12" />
      {/* floor grid + inset border */}
      {lines.map(([a, b], i) => (
        <Path
          key={i}
          d={`M${a[0]},${a[1]} L${b[0]},${b[1]}`}
          stroke="rgba(10,42,74,0.055)"
          strokeWidth={0.9}
        />
      ))}
      <Polygon
        points={pts([wp(inset, inset), wp(PW - inset, inset), wp(PW - inset, PW - inset), wp(inset, PW - inset)])}
        fill="none"
        stroke="rgba(10,42,74,0.13)"
        strokeWidth={1}
        strokeLinejoin="round"
      />
      {/* sheen + lit front rim */}
      <Polygon points={pts([wp(0, 0), wp(62, 0), wp(0, 62)])} fill="#FFFFFF" opacity={0.3} />
      <Polygon
        points={pts([wp(0, 0), wp(PW, 0), wp(PW, PW), wp(0, PW)])}
        fill="none"
        stroke="rgba(10,42,74,0.1)"
        strokeWidth={0.9}
        strokeLinejoin="round"
      />
      <Path
        d={`M${frontL[0]},${frontL[1]} L${corner[0]},${corner[1]} L${frontR[0]},${frontR[1]}`}
        fill="none"
        stroke="#FFFFFF"
        strokeWidth={1.4}
        strokeOpacity={0.95}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </G>
  );
}

/** Contact shadows for the three objects (light comes from the upper left). */
function ContactShadows() {
  const [tx, ty] = wp(AXIS, TILE_Y);
  const [bx, by] = wp(AXIS, BATT_Y);
  const [lx, ly] = wp(AXIS, BULB_Y);
  return (
    <G>
      <Ellipse cx={tx + 12} cy={ty + 6} rx={58} ry={27} fill="url(#plShadow)" />
      <Ellipse cx={tx + 5} cy={ty + 3} rx={44} ry={21} fill="url(#shadow)" opacity={0.7} />
      <Ellipse cx={bx + 10} cy={by + 5} rx={34} ry={16} fill="url(#plShadow)" />
      <Ellipse cx={bx + 4} cy={by + 2} rx={24} ry={11.5} fill="url(#shadow)" opacity={0.75} />
      <Ellipse cx={lx + 10} cy={ly + 5} rx={32} ry={15} fill="url(#plShadow)" />
      <Ellipse cx={lx + 4} cy={ly + 2} rx={22} ry={10.5} fill="url(#shadow)" opacity={0.7} />
    </G>
  );
}

/** Glass bulb on a dark pedestal with a threaded socket and a glowing filament. */
function BulbArt() {
  const [cx, by] = wp(AXIS, BULB_Y);
  const pr = 13; // pedestal radius
  const ph = 9;
  const sr = 10; // socket radius
  const sh = 13;
  const cr = 11; // ceramic collar
  const ch = 4;
  const socketBase = by - ph;
  const collarBase = socketBase - sh;
  const neck = collarBase - ch; // where the glass starts
  const jy = neck - 14; // where the neck meets the globe
  const R = 34;
  const gy = jy - Math.sqrt(R * R - 24 * 24); // globe centre
  const srx = sr * ERX;
  const sry = sr * ERY;
  const glass =
    `M${cx - 12},${neck} Q${cx - 14},${neck - 8} ${cx - 24},${jy} ` +
    `A${R},${R} 0 1 1 ${cx + 24},${jy} Q${cx + 14},${neck - 8} ${cx + 12},${neck} Z`;
  const prx = pr * ERX;
  const pry = pr * ERY;
  const fy = gy + 8; // filament base height
  return (
    <G transform={scaleAbout(cx, by, OBJ_S)}>
      {/* pedestal with a glowing orange ring */}
      <Cyl cx={cx} cy={by} r={pr} h={ph} body="url(#cylBody)" top="url(#inkT)" stroke="rgba(255,255,255,0.18)" />
      <Ellipse
        cx={cx}
        cy={by - ph}
        rx={prx * 0.78}
        ry={pry * 0.78}
        fill="none"
        stroke="#FB923C"
        strokeWidth={1.1}
        strokeOpacity={0.9}
      />
      {/* threaded steel socket */}
      <Cyl cx={cx} cy={socketBase} r={sr} h={sh} body="url(#cylSteel)" top="url(#chrome)" />
      {[0.33, 0.66].map((k) => (
        <G key={k}>
          <Path
            d={`M${cx - srx},${socketBase - sh * k} A${srx},${sry} 0 0 0 ${cx + srx},${socketBase - sh * k}`}
            fill="none"
            stroke="rgba(0,0,0,0.38)"
            strokeWidth={1.3}
          />
          <Path
            d={`M${cx - srx},${socketBase - sh * k - 1.3} A${srx},${sry} 0 0 0 ${cx + srx},${socketBase - sh * k - 1.3}`}
            fill="none"
            stroke="rgba(255,255,255,0.55)"
            strokeWidth={0.8}
          />
        </G>
      ))}
      {/* ceramic collar */}
      <Cyl cx={cx} cy={collarBase} r={cr} h={ch} body="url(#cylCream)" top="#E6DFD0" stroke="rgba(0,0,0,0.22)" />
      {/* glass */}
      <Path d={glass} fill="url(#glass)" />
      <Circle cx={cx} cy={gy - 2} r={29} fill="url(#bulbCore)" />
      {/* filament + supports */}
      <Path
        d={`M${cx - 4},${neck - 2} L${cx - 9},${fy - 6} M${cx + 4},${neck - 2} L${cx + 9},${fy - 6}`}
        stroke="rgba(120,70,20,0.7)"
        strokeWidth={1.1}
        strokeLinecap="round"
        fill="none"
      />
      <Path
        d={`M${cx - 9},${fy - 6} L${cx - 6},${fy - 12} L${cx - 3},${fy - 4} L${cx},${fy - 14} L${cx + 3},${fy - 4} L${cx + 6},${fy - 12} L${cx + 9},${fy - 6}`}
        stroke="#F59E0B"
        strokeWidth={5}
        strokeOpacity={0.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        fill="none"
      />
      <Path
        d={`M${cx - 9},${fy - 6} L${cx - 6},${fy - 12} L${cx - 3},${fy - 4} L${cx},${fy - 14} L${cx + 3},${fy - 4} L${cx + 6},${fy - 12} L${cx + 9},${fy - 6}`}
        stroke="#FFFBE0"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        fill="none"
      />
      {/* glass edge + reflections */}
      <Path d={glass} fill="none" stroke="rgba(217,119,6,0.3)" strokeWidth={2.4} strokeLinejoin="round" />
      <Path d={glass} fill="none" stroke="rgba(255,255,255,0.75)" strokeWidth={1.1} strokeLinejoin="round" />
      <Path
        d={`M${cx - 26},${gy - 2} A27,27 0 0 1 ${cx - 9},${gy - 25}`}
        stroke="#FFFFFF"
        strokeWidth={3.4}
        strokeLinecap="round"
        strokeOpacity={0.85}
        fill="none"
      />
      <Circle cx={cx - 17} cy={gy - 21} r={1.6} fill="#FFFFFF" opacity={0.9} />
      <Path
        d={`M${cx + 25},${gy + 4} A27,27 0 0 1 ${cx + 15},${gy + 20}`}
        stroke="#FFFFFF"
        strokeWidth={2}
        strokeLinecap="round"
        strokeOpacity={0.4}
        fill="none"
      />
    </G>
  );
}

/** A cylindrical power cell: steel body, orange label with a bolt, charge LEDs, terminal. */
function BatteryArt({ charge }: { charge: SharedValue<number> }) {
  const [bx, by] = wp(AXIS, BATT_Y);
  const r = 14;
  const h = 44;
  const rx = r * ERX;
  const ry = r * ERY;
  const x0 = bx - rx;
  const x1 = bx + rx;
  const top = by - h;
  const b1 = by - 27; // label band, top edge
  const b2 = by - 10; // label band, bottom edge
  const front = (dx: number) => ry * Math.sqrt(1 - (dx / rx) ** 2);
  const ledZ = by - 36;
  const bolt = (cx: number, cy: number) =>
    [
      [2.6, -7.5],
      [-4.2, 1],
      [-0.5, 1],
      [-2.4, 7.5],
      [4.4, -1.6],
      [0.7, -1.6],
    ]
      .map(([a, b]) => `${(cx + a).toFixed(1)},${(cy + b).toFixed(1)}`)
      .join(" ");
  const boltY = (b1 + b2) / 2 + ry;
  const gx = bx - rx * 0.52;
  const nrx = 4.9;
  const nry = 2.8;
  return (
    <G transform={scaleAbout(bx, by, OBJ_S)}>
      {/* body */}
      <Path d={`M${x0},${top} L${x0},${by} A${rx},${ry} 0 0 0 ${x1},${by} L${x1},${top} Z`} fill="url(#cylBody)" />
      {/* label band */}
      <Path
        d={`M${x0},${b1} A${rx},${ry} 0 0 0 ${x1},${b1} L${x1},${b2} A${rx},${ry} 0 0 1 ${x0},${b2} Z`}
        fill="url(#cylBand)"
      />
      <Polygon points={bolt(bx, boltY)} fill="#FFFFFF" opacity={0.95} />
      {/* LED slot + LEDs */}
      <Polygon points={rectPts(bx - 15, ledZ + ry - 3.8, 30, 7.6)} fill="rgba(0,0,0,0.55)" />
      {[-9.5, 0, 9.5].map((dx, i) => (
        <Led
          key={i}
          i={i}
          charge={charge}
          pts={rectPts(bx + dx - 3.4, ledZ + front(dx) - 1.8, 6.8, 3.6)}
        />
      ))}
      {/* long highlight down the left, soft rim on the right */}
      <Polygon
        points={rectPts(gx - 1.6, top + ry * 0.85, 3.2, h)}
        fill="#FFFFFF"
        opacity={0.2}
      />
      <Polygon
        points={rectPts(bx + rx * 0.8, top + ry * 0.6, 2.6, h - 3)}
        fill="#FDBA74"
        opacity={0.3}
      />
      {/* base bevel */}
      <Path
        d={`M${x0},${by - 1.5} A${rx},${ry} 0 0 0 ${x1},${by - 1.5}`}
        fill="none"
        stroke="rgba(255,255,255,0.14)"
        strokeWidth={1}
      />
      {/* top cap + terminal */}
      <Ellipse cx={bx} cy={top} rx={rx} ry={ry} fill="url(#chrome)" stroke="rgba(0,0,0,0.35)" strokeWidth={0.8} />
      <Ellipse cx={bx} cy={top} rx={rx * 0.72} ry={ry * 0.72} fill="rgba(0,0,0,0.16)" />
      <Path
        d={`M${bx - nrx},${top - 3.2} L${bx - nrx},${top} A${nrx},${nry} 0 0 0 ${bx + nrx},${top} L${bx + nrx},${top - 3.2} Z`}
        fill="url(#cylSteel)"
      />
      <Ellipse cx={bx} cy={top - 3.2} rx={nrx} ry={nry} fill="#EEF2F6" stroke="rgba(0,0,0,0.25)" strokeWidth={0.6} />
    </G>
  );
}

/** The footstep tile, redrawn small so it fits the plinth. */
function MiniTile() {
  const x0 = AXIS - TILE_S / 2;
  const y0 = TILE_Y - TILE_S / 2;
  const zTop = PZ + 21;
  const p = (x: number, y: number) => iso(x, y, zTop, POY);
  const [ex, ey] = p(AXIS, TILE_Y);
  const [ex0, ey0] = wp(AXIS, TILE_Y);
  const ins = 7;
  return (
    <G transform={scaleAbout(ex0, ey0, OBJ_S)}>
      <Box x={x0} y={y0} z={PZ} w={TILE_S} d={TILE_S} h={12} oy={POY} c={MAT.ink} />
      {/* chrome studs on the front-left face */}
      {[0.28, 0.72].map((k) => {
        const [sx, sy] = iso(x0 + TILE_S * k, y0 + TILE_S, PZ + 6, POY);
        return <Ellipse key={k} cx={sx} cy={sy} rx={2.4} ry={2.8} fill="url(#chrome)" />;
      })}
      <Box x={x0 - 2} y={y0 - 2} z={PZ + 12} w={TILE_S + 4} d={TILE_S + 4} h={3} oy={POY} c={MAT.ink} />
      <Box x={x0 - 1} y={y0 - 1} z={PZ + 15} w={TILE_S + 2} d={TILE_S + 2} h={6} oy={POY} c={MAT.slate} />
      {/* lid details */}
      <Polygon
        points={pts([p(x0 - 1, y0 - 1), p(x0 + TILE_S * 0.62, y0 - 1), p(x0 - 1, y0 + TILE_S * 0.62)])}
        fill="#FFFFFF"
        opacity={0.1}
      />
      <Polygon
        points={pts([
          p(x0 + ins, y0 + ins),
          p(x0 + TILE_S - ins, y0 + ins),
          p(x0 + TILE_S - ins, y0 + TILE_S - ins),
          p(x0 + ins, y0 + TILE_S - ins),
        ])}
        fill="none"
        stroke="#FB923C"
        strokeWidth={1}
        strokeOpacity={0.7}
        strokeLinejoin="round"
      />
      <Ellipse cx={ex} cy={ey} rx={8} ry={4.6} fill="#F97316" opacity={0.3} />
      <Ellipse cx={ex} cy={ey} rx={3} ry={1.7} fill="#FDBA74" />
    </G>
  );
}

/** Tile -> battery -> bulb. */
function PowerScene() {
  const { press, ring } = usePressCycle();
  const pulse = useLoop(900);
  const charge = useSharedValue(0);
  const flow = useSharedValue(0);

  useEffect(() => {
    charge.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 3200, easing: Easing.linear }),
        withDelay(500, withTiming(0, { duration: 0 })),
      ),
      -1,
    );
    flow.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.linear }), -1);
  }, [charge, flow]);

  const tile = useAnimatedStyle(() => ({
    transform: [{ translateY: press.value * 3 * K }],
  }));
  const halo = useAnimatedStyle(() => ({ opacity: 0.6 + pulse.value * 0.4 }));
  const pool = useAnimatedStyle(() => ({ opacity: 0.55 + pulse.value * 0.45 }));

  const [tx, ty] = wp(AXIS, TILE_Y);
  const [lx, ly] = wp(AXIS, BULB_Y);
  const [bx, by] = wp(AXIS, BATT_Y);
  const gy = ly + (-9 - 13 - 4 - 14 - Math.sqrt(34 * 34 - 24 * 24)) * OBJ_S; // bulb globe centre
  const floor = pts([wp(0, 0), wp(PW, 0), wp(PW, PW), wp(0, PW)]);

  return (
    <View style={st.scene}>
      <Layer>
        <Plinth />
        <ContactShadows />
      </Layer>

      <StepRing ring={ring} cx={tx} cy={ty} size={104} />

      {/* warm light from the bulb: soft pool on the plinth + halo around the glass */}
      <Layer style={pool}>
        <Defs>
          <ClipPath id="floorClip">
            <Polygon points={floor} />
          </ClipPath>
        </Defs>
        <G clipPath="url(#floorClip)">
          <Ellipse cx={lx} cy={ly} rx={92} ry={53} fill="url(#pool)" />
        </G>
      </Layer>

      <Layer>
        <EnergyCable d={CABLE_1} flow={flow} />
        <EnergyCable d={CABLE_2} flow={flow} />
      </Layer>

      <Layer style={halo}>
        <Circle cx={lx} cy={gy} r={84} fill="url(#glow)" />
      </Layer>

      {/* back to front: bulb, battery, tile */}
      <Layer>
        <BulbArt />
      </Layer>
      <Layer>
        <BatteryArt charge={charge} />
      </Layer>
      <Layer style={tile}>
        <MiniTile />
      </Layer>

      {/* labels sit in free space beside their own object, clear of the cables */}
      <Tag text="Bulb" top={gy - 9} x={lx + 58} />
      <Tag text="Battery" top={by - 62} x={bx - 138} />
      <Tag text="Tile" top={ty - 6} x={tx + 66} />
    </View>
  );
}

/* --------------------------- hero: pick one visual ------------------------ */

function Visual({
  slide,
  index,
  scrollX,
  isActive,
}: {
  slide: SlideDef;
  index: number;
  scrollX: SharedValue<number>;
  isActive: boolean;
}) {
  const parallax = useAnimatedStyle(() => ({
    transform: [{ translateX: (scrollX.value - index * SCREEN_W) * 0.35 }],
  }));

  return (
    <View style={st.hero}>
      <Animated.View style={[st.heroScene, parallax]}>
        {slide.visual === "tile" && <TileScene />}
        {slide.visual === "dynamo" && <DynamoScene isActive={isActive} />}
        {slide.visual === "power" && <PowerScene />}
      </Animated.View>
    </View>
  );
}

/* ------------------------------ dots indicator ---------------------------- */

function Dot({ index, scrollX }: { index: number; scrollX: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const t = interpolate(
      scrollX.value / SCREEN_W,
      [index - 1, index, index + 1],
      [0, 1, 0],
      Extrapolation.CLAMP,
    );
    return {
      width: withSpring(6 + t * 16, { damping: 20, stiffness: 260 }),
      backgroundColor: interpolateColor(t, [0, 1], ["rgba(10,42,74,0.16)", INK]),
    };
  });
  return <Animated.View style={[st.dot, style]} />;
}

function Dots({ scrollX }: { scrollX: SharedValue<number> }) {
  return (
    <View style={st.dotsRow}>
      {SLIDES.map((_, i) => (
        <Dot key={i} index={i} scrollX={scrollX} />
      ))}
    </View>
  );
}

/* ------------------------------- one slide -------------------------------- */

function Slide({
  slide,
  index,
  scrollX,
  isActive,
}: {
  slide: SlideDef;
  index: number;
  scrollX: SharedValue<number>;
  isActive: boolean;
}) {
  const insets = useSafeAreaInsets();
  const content = useAnimatedStyle(() => ({
    opacity: interpolate(
      scrollX.value,
      [(index - 1) * SCREEN_W, index * SCREEN_W, (index + 1) * SCREEN_W],
      [0, 1, 0],
      Extrapolation.CLAMP,
    ),
    transform: [{ translateX: (scrollX.value - index * SCREEN_W) * 0.28 }],
  }));

  return (
    <View style={{ width: SCREEN_W }}>
      <Visual slide={slide} index={index} scrollX={scrollX} isActive={isActive} />

      {/* top-left pill (mirrors the Skip pill on the right) */}
      <Animated.View
        pointerEvents="none"
        style={[content, st.badgeWrap, { top: insets.top + scale(8) }]}
      >
        <View style={st.badgePill}>
          <Ionicons name="sparkles" size={scale(12)} color={ACCENT} />
          <Text style={st.badgeText}>{slide.badge}</Text>
        </View>
      </Animated.View>

      {/* left-aligned copy block */}
      <Animated.View style={[content, st.copy]}>
        <View style={st.eyebrowRow}>
          <View style={st.eyebrowDot} />
          <Text style={st.eyebrow}>{slide.eyebrow}</Text>
        </View>
        <Text style={st.title}>{slide.title}</Text>
        <Text style={st.body}>{slide.body}</Text>
      </Animated.View>
    </View>
  );
}

/* --------------------------- the boarding screen -------------------------- */

export default function OnboardingScreen({ onDone }: { onDone?: () => void }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scrollX = useSharedValue(0);
  const scrollRef = useRef<Animated.ScrollView>(null);
  const [active, setActive] = useState(0);
  const isLast = active === SLIDES.length - 1;
  const fontsReady = useBrandFonts();

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (e) => {
      scrollX.value = e.contentOffset.x;
    },
  });

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.min(
      SLIDES.length - 1,
      Math.max(0, Math.round(e.nativeEvent.contentOffset.x / SCREEN_W)),
    );
    setActive((prev) => (prev === next ? prev : next));
  };

  const goTo = (i: number) => {
    scrollRef.current?.scrollTo({ x: i * SCREEN_W, animated: true });
  };

  const finish = () => {
    AsyncStorage.setItem(ONBOARDING_SEEN_KEY, "1").catch(() => {});
    if (onDone) onDone();
    else router.replace("/");
  };

  if (!fontsReady) return <View style={st.screen} />;

  return (
    <View style={st.screen}>
      <ScreenBackdrop />
      <Animated.ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        bounces={false}
        onScroll={scrollHandler}
        scrollEventThrottle={16}
        onMomentumScrollEnd={onScroll}
        onScrollEndDrag={onScroll}
        style={st.pager}
      >
        {SLIDES.map((slide, i) => (
          <Slide key={i} slide={slide} index={i} scrollX={scrollX} isActive={i === active} />
        ))}
      </Animated.ScrollView>

      <View style={[st.skipRow, { top: insets.top + scale(8) }]}>
        <AnimatedPressable onPress={finish}>
          <View style={st.skipPill}>
            <Text style={st.skipText}>Skip</Text>
            <Ionicons name="chevron-forward" size={scale(13)} color={MUTED} />
          </View>
        </AnimatedPressable>
      </View>

      <View style={[st.bottom, { paddingBottom: insets.bottom + scale(16) }]}>
        <View style={st.dotsWrap} pointerEvents="none">
          <Dots scrollX={scrollX} />
        </View>
        <View style={st.actionsRow}>
          <AnimatedPressable
            style={{ flex: 1 }}
            onPress={() => (isLast ? finish() : goTo(active + 1))}
          >
            <View style={st.primaryButton}>
              <Text style={st.primaryText}>{isLast ? "Get started" : "Next"}</Text>
            </View>
          </AnimatedPressable>
        </View>
      </View>
    </View>
  );
}

/* --------------------------------- styles --------------------------------- */

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#FFFFFF" },
  pager: { flex: 1 },

  hero: {
    width: "100%",
    height: HERO_H,
    overflow: "hidden",
  },
  heroScene: {
    ...FILL,
    alignItems: "center",
    justifyContent: "center",
  },
  scene: { width: SCENE_W, height: SCENE_H },
  watermark: {
    position: "absolute",
    top: scale(64),
    left: -SCREEN_W * 0.04,
    width: SCREEN_W * 1.08,
    textAlign: "center",
    color: "rgba(249,115,22,0.07)",
    fontSize: scale(84),
    fontFamily: brand.extrabold,
    letterSpacing: -2,
  },

  tag: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: scale(8),
    paddingVertical: scale(3),
    borderRadius: 99,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  tagDot: {
    width: scale(6),
    height: scale(6),
    borderRadius: 99,
    backgroundColor: ACCENT,
    marginRight: scale(5),
  },
  tagText: {
    color: INK,
    fontSize: scale(10.5),
    fontFamily: brand.bold,
  },

  badgeWrap: {
    position: "absolute",
    left: scale(20),
    zIndex: 10,
  },
  badgePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: scale(6),
    paddingHorizontal: scale(13),
    paddingVertical: scale(7),
    borderRadius: 99,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
  },
  badgeText: { color: INK, fontSize: scale(12.5), fontFamily: brand.bold },

  copy: {
    marginTop: -scale(COPY_OVERLAP),
    paddingHorizontal: scale(24),
    alignItems: "flex-start",
  },
  eyebrowRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: scale(8),
  },
  eyebrowDot: {
    width: scale(6),
    height: scale(6),
    borderRadius: 99,
    backgroundColor: ACCENT,
    marginRight: scale(7),
  },
  eyebrow: {
    color: MUTED,
    fontSize: scale(13),
    fontFamily: brand.bold,
  },
  title: {
    color: INK,
    fontSize: scale(46),
    lineHeight: scale(50),
    letterSpacing: -1.2,
    fontFamily: TITLE_FONT,
    textAlign: "left",
    marginBottom: scale(10),
  },
  body: {
    color: MUTED,
    fontSize: scale(14.5),
    lineHeight: scale(22),
    fontFamily: brand.medium,
    textAlign: "left",
    maxWidth: scale(300),
  },

  skipRow: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "flex-end",
    paddingHorizontal: scale(20),
    zIndex: 10,
  },
  skipPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: scale(14),
    paddingVertical: scale(7),
    borderRadius: 99,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: LINE,
  },
  skipText: {
    color: MUTED,
    fontSize: scale(12.5),
    fontFamily: brand.bold,
    marginRight: scale(2),
  },

  dotsWrap: { paddingBottom: scale(14), paddingLeft: scale(2) },
  dotsRow: { flexDirection: "row", alignItems: "center", gap: scale(6) },
  dot: { height: scale(6), borderRadius: 99 },

  bottom: { paddingHorizontal: scale(24), paddingTop: scale(10) },
  actionsRow: { flexDirection: "row", alignItems: "center", gap: scale(12) },
  primaryButton: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 99,
    backgroundColor: BUTTON,
    paddingVertical: scale(18),
    paddingHorizontal: scale(24),
  },
  primaryText: { color: "#FFFFFF", fontSize: scale(16), fontFamily: brand.extrabold },
});