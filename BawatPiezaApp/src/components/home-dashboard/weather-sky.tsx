import React from "react";
import {
  Animated,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import type { RainIntensity, SkyKind } from "../../lib/weather";
import type { HolidayKind } from "../../lib/holidays";
import { HolidayLayer } from "./holiday-layer";
import { clamp, rng, travel, useLoop, useReduceMotion } from "./sky-motion";

/**
 * Light, see-through weather layer drawn over the whole 3D tile scene.
 *
 * - Everything is small, thin and translucent, so the scene underneath stays
 *   clearly readable. Touches pass straight through (`pointerEvents="none"`).
 * - No background, tint, dimming or flash: the card keeps its own colour no
 *   matter what the weather is. Only the objects themselves (sun, clouds,
 *   rain, wind, leaves) are drawn.
 * - Every animation runs on the native driver, and it is memoised on
 *   primitive props, so telemetry re-renders do not touch it.
 * - Honours the system "reduce motion" setting (draws a still frame).
 */

export type WeatherSkyProps = {
  sky: SkyKind | null;
  dark?: boolean;
  isDay?: boolean;
  dayProgress?: number;
  nightProgress?: number;
  moonPhase?: number;
  /** 0-100 */
  cloudCoverPct?: number;
  windSpeedKmh?: number;
  /** 0-100. Only used as a fallback when `rainIntensity` is missing (previews). */
  rainChancePct?: number;
  /** How hard it is raining right now: drives drop count, tilt, speed and clouds. */
  rainIntensity?: RainIntensity;
  stormy?: boolean;
  /** Draws that holiday's decorations over the scene (null = none). */
  holiday?: HolidayKind | null;
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function moonShadowPath(
  cx: number,
  cy: number,
  radius: number,
  phase: number,
): string {
  const normalizedPhase = ((phase % 1) + 1) % 1;
  const waxing = normalizedPhase < 0.5;
  const halfProgress = waxing
    ? normalizedPhase * 2
    : (normalizedPhase - 0.5) * 2;
  const terminatorRadius = Math.max(
    0.001,
    Math.abs(Math.cos(normalizedPhase * Math.PI * 2)) * radius,
  );
  const outerSweep = waxing ? 0 : 1;
  const terminatorDirection = halfProgress < 0.5 ? 1 : -1;
  const terminatorControlX = cx + terminatorDirection * terminatorRadius * 1.333;

  return [
    `M ${cx} ${cy - radius}`,
    `A ${radius} ${radius} 0 0 ${outerSweep} ${cx} ${cy + radius}`,
    `C ${terminatorControlX} ${cy + radius / 3} ${terminatorControlX} ${cy - radius / 3} ${cx} ${cy - radius}`,
    "Z",
  ].join(" ");
}

/* ------------------------------------------------------------------ */
/* colours that stay readable on both a light and a dark card          */
/* ------------------------------------------------------------------ */

type CloudTone = { lit: string; mid: string; shade: string };

type Palette = {
  fair: CloudTone;
  fairNight: CloudTone;
  storm: CloudTone;
  stormNight: CloudTone;
  rain: string;
  rainTail: string;
  wind: string;
  star: string;
  moonFace: string;
  moonEdge: string;
  moonShadow: string;
  moonGlow: string;
  moonCrater: string;
};

const PALETTES: Record<"light" | "dark", Palette> = {
  light: {
    fair: { lit: "#F6FAFF", mid: "#B4C8E0", shade: "#7893B8" },
    fairNight: { lit: "#C3CFE4", mid: "#8497B8", shade: "#52668C" },
    storm: { lit: "#8996A8", mid: "#6B7A8E", shade: "#44516A" },
    stormNight: { lit: "#5C6A82", mid: "#43506A", shade: "#262F44" },
    rain: "#3F86DD",
    rainTail: "#9CC4F2",
    wind: "#6E9CC4",
    star: "#5B6B9A",
    moonFace: "#FBEFB8",
    moonEdge: "#E7CF7A",
    moonShadow: "#71809A",
    moonGlow: "#F2D77A",
    moonCrater: "#B79D4A",
  },
  dark: {
    fair: { lit: "#FFFFFF", mid: "#DCE6F3", shade: "#98AAC2" },
    fairNight: { lit: "#DCE4F2", mid: "#A9B7CE", shade: "#66758F" },
    storm: { lit: "#A7B2C0", mid: "#7D8A9A", shade: "#4B5666" },
    stormNight: { lit: "#7A8699", mid: "#566174", shade: "#323B4B" },
    rain: "#EAF4FF",
    rainTail: "#B9D4EE",
    wind: "#FFFFFF",
    star: "#FFFFFF",
    moonFace: "#FFFFFF",
    moonEdge: "#CBD5E8",
    moonShadow: "#1B2638",
    moonGlow: "#8FB0FF",
    moonCrater: "#9AA8C4",
  },
};

/* ------------------------------------------------------------------ */
/* volumetric cloud                                                    */
/* ------------------------------------------------------------------ */

// cx, cy, r as fractions of the cloud width (height is ~0.52 x width)
const PUFFS: ReadonlyArray<readonly [number, number, number]> = [
  [0.17, 0.37, 0.11],
  [0.33, 0.27, 0.15],
  [0.55, 0.2, 0.18],
  [0.76, 0.29, 0.14],
  [0.89, 0.38, 0.09],
  [0.5, 0.37, 0.17],
];

const CLOUD_ASPECT = 0.52;

const Cloud = React.memo(function Cloud({
  width,
  tone,
  opacity,
  uid,
}: {
  width: number;
  tone: CloudTone;
  opacity: number;
  uid: string;
}) {
  const h = width * CLOUD_ASPECT;
  return (
    <Svg width={width} height={h} style={{ opacity }}>
      <Defs>
        <RadialGradient id={`${uid}-shade`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={tone.shade} stopOpacity={0.95} />
          <Stop offset="0.65" stopColor={tone.shade} stopOpacity={0.55} />
          <Stop offset="1" stopColor={tone.shade} stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id={`${uid}-lit`} cx="45%" cy="38%" r="58%">
          <Stop offset="0" stopColor={tone.lit} stopOpacity={1} />
          <Stop offset="0.55" stopColor={tone.mid} stopOpacity={0.9} />
          <Stop offset="1" stopColor={tone.mid} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      {/* underside shadow first, so the lit tops sit in front of it */}
      {PUFFS.map(([x, y, r], i) => (
        <Circle
          key={`s${i}`}
          cx={x * width}
          cy={(y + 0.05) * width}
          r={r * width * 1.1}
          fill={`url(#${uid}-shade)`}
        />
      ))}
      {PUFFS.map(([x, y, r], i) => (
        <Circle
          key={`l${i}`}
          cx={x * width}
          cy={y * width}
          r={r * width * 1.15}
          fill={`url(#${uid}-lit)`}
        />
      ))}
    </Svg>
  );
});

type CloudSpec = {
  width: number;
  top: number;
  opacity: number;
  phase: number;
  seconds: number;
};

/** Clouds drift through the upper half of the scene (same as the rainy sky). */
const upperSky = (H: number) => (w: number, rv: number) =>
  rv * Math.max(0, H * 0.5 - w * CLOUD_ASPECT);

/** Small clouds: they are accents, not a ceiling over the scene. */
function buildClouds(
  seed: number,
  count: number,
  W: number,
  H: number,
  baseSeconds: number,
  opacityRange: readonly [number, number],
  placeTop: (width: number, r: number) => number,
): CloudSpec[] {
  const rand = rng(seed);
  return Array.from({ length: count }, () => {
    const width = clamp(W * (0.15 + rand() * 0.13), 48, 118);
    return {
      width,
      top: placeTop(width, rand()),
      opacity: opacityRange[0] + rand() * (opacityRange[1] - opacityRange[0]),
      phase: rand(),
      seconds: baseSeconds * (0.8 + rand() * 0.5),
    };
  });
}

/** One drifting cloud. Each has its own loop so speeds differ (parallax). */
function DriftingCloud({
  spec,
  W,
  tone,
  uid,
  animate,
}: {
  spec: CloudSpec;
  W: number;
  tone: CloudTone;
  uid: string;
  animate: boolean;
}) {
  const loop = useLoop(spec.seconds * 1000, animate, spec.phase);
  const x = animate
    ? travel(loop, -spec.width - 2, W + 2)
    : spec.phase * (W - spec.width);
  return (
    <Animated.View
      style={{
        position: "absolute",
        top: spec.top,
        left: 0,
        transform: [{ translateX: x }],
      }}
    >
      <Cloud width={spec.width} tone={tone} opacity={spec.opacity} uid={uid} />
    </Animated.View>
  );
}

/**
 * Stars + moon. Used for clear nights and, dimmed by `strength`, behind the
 * clouds on rainy or breezy nights so those no longer look like daytime.
 */
function NightSky({
  W,
  H,
  p,
  nightProgress,
  moonPhase,
  cloud,
  animate,
  strength = 1,
}: {
  W: number;
  H: number;
  p: Palette;
  nightProgress: number;
  moonPhase: number;
  cloud: number;
  animate: boolean;
  strength?: number;
}) {
  const progress = clamp(nightProgress, 0, 1);
  const sx = W * (0.92 - nightProgress * 0.84);
  const sy = H * (0.31 - Math.sin(Math.PI * progress) * 0.18);
  const r = Math.min(W, H) * 0.2;
  const moonIllumination = (1 - Math.cos(2 * Math.PI * moonPhase)) / 2;
  const twinkleA = useLoop(3100, animate);
  const twinkleB = useLoop(4300, animate);
  const stars = React.useMemo(() => {
    const rand = rng(29);
    return Array.from({ length: 16 }, (_, i) => ({
      x: rand() * W,
      y: 6 + rand() * H * 0.5,
      r: 0.6 + rand() * 0.9,
      group: i % 2,
    }));
  }, [W, H]);

  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { opacity: strength }]}
    >
          {[0, 1].map((group) => (
            <Animated.View
              key={group}
              style={[
                StyleSheet.absoluteFill,
                {
                  opacity: (group === 0 ? twinkleA : twinkleB).interpolate({
                    inputRange: [0, 0.5, 1],
                    outputRange: [0.3, 1, 0.3],
                  }),
                },
              ]}
            >
              <Svg width={W} height={H}>
                {stars
                  .filter((s) => s.group === group)
                  .map((s, i) => (
                    <Circle
                      key={i}
                      cx={s.x}
                      cy={s.y}
                      r={s.r}
                      fill={p.star}
                      fillOpacity={0.7 * (1 - cloud * 0.6)}
                    />
                  ))}
              </Svg>
            </Animated.View>
          ))}
          <Svg
            style={[StyleSheet.absoluteFill, { opacity: 1 - cloud * 0.5 }]}
            width={W}
            height={H}
          >
            <Defs>
              <RadialGradient id="moonGlow" cx="50%" cy="50%" r="50%">
                <Stop offset="0.3" stopColor={p.moonGlow} stopOpacity={0.5} />
                <Stop offset="1" stopColor={p.moonGlow} stopOpacity={0} />
              </RadialGradient>
              <RadialGradient id="moonFace" cx="38%" cy="35%" r="70%">
                <Stop offset="0" stopColor={p.moonFace} />
                <Stop offset="1" stopColor={p.moonEdge} />
              </RadialGradient>
            </Defs>
            <Circle
              cx={sx}
              cy={sy}
              r={r * 0.95}
              fill="url(#moonGlow)"
              opacity={0.15 + moonIllumination * 0.85}
            />
            <Circle cx={sx} cy={sy} r={r * 0.42} fill="url(#moonFace)" />
            <Circle
              cx={sx - r * 0.13}
              cy={sy - r * 0.06}
              r={r * 0.09}
              fill={p.moonCrater}
              fillOpacity={0.35}
            />
            <Circle
              cx={sx + r * 0.11}
              cy={sy + r * 0.12}
              r={r * 0.06}
              fill={p.moonCrater}
              fillOpacity={0.3}
            />
            <Path
              d={moonShadowPath(sx, sy, r * 0.42, moonPhase)}
              fill={p.moonShadow}
              fillOpacity={0.78}
            />
          </Svg>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* sunny                                                               */
/* ------------------------------------------------------------------ */

function SunnyLayer({
  W,
  H,
  p,
  isDay,
  dayProgress,
  nightProgress,
  moonPhase,
  cloudPct,
  animate,
}: {
  W: number;
  H: number;
  p: Palette;
  isDay: boolean;
  dayProgress: number;
  nightProgress: number;
  moonPhase: number;
  cloudPct: number;
  animate: boolean;
}) {
  const cloud = clamp(cloudPct / 100, 0, 1);
  const progress = clamp(isDay ? dayProgress : nightProgress, 0, 1);
  const sx = W * (isDay ? 0.08 + dayProgress * 0.84 : 0.92 - nightProgress * 0.84);
  const sy = H * (0.31 - Math.sin(Math.PI * progress) * 0.18);
  const r = Math.min(W, H) * 0.2; // small sun/moon tucked in the top corner
  const sunVisibility = (1 - cloud * 0.6) * 0.9;

  const rays = useLoop(90000, animate && isDay);
  const pulse = useLoop(5200, animate);

  const rayAngles = React.useMemo(() => {
    const rand = rng(11);
    return Array.from({ length: 12 }, (_, i) => ({
      a: (i / 12) * Math.PI * 2 + rand() * 0.2,
      w: 0.06 + rand() * 0.07,
    }));
  }, []);

  const clouds = React.useMemo(
    () =>
      buildClouds(
        7,
        4 + Math.round(cloud * 2),
        W,
        H,
        80,
        [0.34 + cloud * 0.1, 0.5 + cloud * 0.1],
        upperSky(H),
      ),
    [W, H, cloud],
  );

  const pulseScale = pulse.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [1, 1.07, 1],
  });
  const spin = rays.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });

  return (
    <>
      {isDay ? (
        <>
          <Animated.View
            style={{
              position: "absolute",
              left: sx - r,
              top: sy - r,
              width: r * 2,
              height: r * 2,
              opacity: sunVisibility,
              transform: [{ rotate: spin }],
            }}
          >
            <Svg width={r * 2} height={r * 2}>
              <Defs>
                <RadialGradient
                  id="rayFade"
                  gradientUnits="userSpaceOnUse"
                  cx={r}
                  cy={r}
                  r={r}
                >
                  <Stop offset="0" stopColor="#FFC83D" stopOpacity={0.45} />
                  <Stop offset="1" stopColor="#FFB000" stopOpacity={0} />
                </RadialGradient>
              </Defs>
              {rayAngles.map(({ a, w }, i) => (
                <Path
                  key={i}
                  d={`M${r} ${r} L${r + Math.cos(a - w) * r} ${
                    r + Math.sin(a - w) * r
                  } L${r + Math.cos(a + w) * r} ${r + Math.sin(a + w) * r} Z`}
                  fill="url(#rayFade)"
                />
              ))}
            </Svg>
          </Animated.View>

          <Animated.View
            style={{
              position: "absolute",
              left: sx - r * 0.8,
              top: sy - r * 0.8,
              opacity: sunVisibility,
              transform: [{ scale: pulseScale }],
            }}
          >
            <Svg width={r * 1.6} height={r * 1.6}>
              <Defs>
                <RadialGradient id="sunCorona" cx="50%" cy="50%" r="50%">
                  <Stop offset="0" stopColor="#FFFFFF" stopOpacity={1} />
                  <Stop offset="0.2" stopColor="#FFF3B8" stopOpacity={1} />
                  <Stop offset="0.38" stopColor="#FFD23F" stopOpacity={1} />
                  <Stop offset="0.6" stopColor="#FFB020" stopOpacity={0.45} />
                  <Stop offset="1" stopColor="#FF9A3C" stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Circle
                cx={r * 0.8}
                cy={r * 0.8}
                r={r * 0.8}
                fill="url(#sunCorona)"
              />
            </Svg>
          </Animated.View>
        </>
      ) : (
        <NightSky
          W={W}
          H={H}
          p={p}
          nightProgress={nightProgress}
          moonPhase={moonPhase}
          cloud={cloud}
          animate={animate}
        />
      )}

      {clouds.map((spec, i) => (
        <DriftingCloud
          key={i}
          spec={spec}
          W={W}
          tone={isDay ? p.fair : p.fairNight}
          uid={`sc${i}`}
          animate={animate}
        />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* rainy                                                               */
/* ------------------------------------------------------------------ */

/**
 * One depth layer of rain. A slightly rotated container holds two identical
 * vertical tiles; sliding it by exactly one tile height loops seamlessly,
 * and the rotation tilts the whole fall the way wind would.
 */
const RainSheet = React.memo(function RainSheet({
  W,
  H,
  count,
  streakWidth,
  lenMin,
  lenMax,
  durationMs,
  opacity,
  seed,
  angleDeg,
  color,
  tail,
  animate,
}: {
  W: number;
  H: number;
  count: number;
  streakWidth: number;
  lenMin: number;
  lenMax: number;
  durationMs: number;
  opacity: number;
  seed: number;
  angleDeg: number;
  color: string;
  tail: string;
  animate: boolean;
}) {
  // big enough to still cover the strip once it is rotated
  const cw = Math.ceil(W * 1.25);
  const ch = Math.ceil(H + W * 0.45);
  const loop = useLoop(durationMs, animate);
  const streaks = React.useMemo(() => {
    const rand = rng(seed);
    return Array.from({ length: count }, () => {
      const len = lenMin + rand() * (lenMax - lenMin);
      return { x: rand() * cw, y: rand() * Math.max(1, ch - len), len };
    });
  }, [cw, ch, count, lenMin, lenMax, seed]);

  const y = loop.interpolate({ inputRange: [0, 1], outputRange: [0, ch] });
  const gid = `rain${seed}`;

  return (
    <View
      style={{
        position: "absolute",
        left: (W - cw) / 2,
        top: (H - ch) / 2,
        width: cw,
        height: ch,
        opacity,
        transform: [{ rotate: `${angleDeg}deg` }],
      }}
    >
      <Animated.View
        style={{
          position: "absolute",
          top: -ch,
          left: 0,
          width: cw,
          height: ch * 2,
          transform: [{ translateY: animate ? y : 0 }],
        }}
      >
        <Svg width={cw} height={ch * 2}>
          <Defs>
            <LinearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={tail} stopOpacity={0} />
              <Stop offset="1" stopColor={color} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          {[0, ch].map((offset) =>
            streaks.map((s, i) => (
              <Rect
                key={`${offset}-${i}`}
                x={s.x}
                y={s.y + offset}
                width={streakWidth}
                height={s.len}
                rx={streakWidth / 2}
                fill={`url(#${gid})`}
              />
            )),
          )}
        </Svg>
      </Animated.View>
    </View>
  );
});

/** A tiny ring that spreads and fades where a drop lands. */
function Ripple({
  x,
  bottom,
  size,
  seconds,
  phase,
  color,
  animate,
}: {
  x: number;
  bottom: number;
  size: number;
  seconds: number;
  phase: number;
  color: string;
  animate: boolean;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const scaleX = animate ? travel(loop, 0.25, 1) : 0.7;
  const opacity = animate ? travel(loop, 0.55, 0) : 0.3;
  return (
    <Animated.View
      style={{
        position: "absolute",
        left: x,
        bottom,
        width: size,
        height: size * 0.3,
        borderRadius: size,
        borderWidth: 1,
        borderColor: color,
        opacity,
        transform: [{ scaleX }],
      }}
    />
  );
}

/** How each rain level looks: drop density, tilt, fall speed, cloud cover. */
const RAIN_LOOK: Record<
  Exclude<RainIntensity, "none">,
  {
    density: number;
    angle: number;
    speed: number;
    streak: number;
    clouds: number;
    cloudOpacity: readonly [number, number];
    ripples: number;
    bigDrops: boolean;
  }
> = {
  light: {
    density: 0.4,
    angle: 3,
    speed: 1.3,
    streak: 0.8,
    clouds: 3,
    cloudOpacity: [0.2, 0.36],
    ripples: 4,
    bigDrops: false,
  },
  moderate: {
    density: 1,
    angle: 8,
    speed: 1,
    streak: 1,
    clouds: 4,
    cloudOpacity: [0.26, 0.46],
    ripples: 8,
    bigDrops: true,
  },
  heavy: {
    density: 1.6,
    angle: 11,
    speed: 0.8,
    streak: 1.05,
    clouds: 5,
    cloudOpacity: [0.36, 0.56],
    ripples: 10,
    bigDrops: true,
  },
  intense: {
    density: 2.1,
    angle: 16,
    speed: 0.65,
    streak: 1.15,
    clouds: 6,
    cloudOpacity: [0.46, 0.66],
    ripples: 10,
    bigDrops: true,
  },
};

function RainyLayer({
  W,
  H,
  p,
  intensity,
  stormy,
  isDay,
  nightProgress,
  moonPhase,
  animate,
}: {
  W: number;
  H: number;
  p: Palette;
  intensity: Exclude<RainIntensity, "none">;
  stormy: boolean;
  isDay: boolean;
  nightProgress: number;
  moonPhase: number;
  animate: boolean;
}) {
  const look = RAIN_LOOK[intensity];
  const k = look.density;
  const angle = look.angle + (stormy ? 4 : 0);
  const speed = look.speed * (stormy ? 0.9 : 1);
  const stormTone = isDay ? p.storm : p.stormNight;

  // storm clouds sit along the top edge; rain falls out from under them
  const clouds = React.useMemo(
    () =>
      buildClouds(
        3,
        look.clouds + (stormy ? 1 : 0),
        W,
        H,
        80,
        look.cloudOpacity,
        (w, rv) => rv * Math.max(0, H * 0.5 - w * CLOUD_ASPECT),
      ),
    [W, H, stormy, look.clouds, look.cloudOpacity],
  );

  const ripples = React.useMemo(() => {
    const rand = rng(77);
    return Array.from({ length: 10 }, () => ({
      x: rand() * (W - 20),
      bottom: 6 + rand() * H * 0.4,
      size: 9 + rand() * 9,
      seconds: 0.9 + rand() * 0.9,
      phase: rand(),
    })).slice(0, look.ripples);
  }, [W, H, look.ripples]);

  // lightning: a small bolt that flickers, never a full-card flash
  const flash = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!stormy || !animate) {
      flash.setValue(0);
      return;
    }
    const to = (v: number, d: number) =>
      Animated.timing(flash, {
        toValue: v,
        duration: d,
        useNativeDriver: true,
      });
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(4200),
        to(1, 50),
        to(0.2, 70),
        to(0.9, 60),
        to(0, 260),
        Animated.delay(2600),
        to(0.8, 60),
        to(0, 240),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [flash, stormy, animate]);

  const boltH = H * 0.22;

  return (
    <>
      {!isDay ? (
        <NightSky
          W={W}
          H={H}
          p={p}
          nightProgress={nightProgress}
          moonPhase={moonPhase}
          cloud={0.8}
          animate={animate}
          strength={0.55}
        />
      ) : null}
      <RainSheet
        W={W}
        H={H}
        seed={101}
        count={Math.round(30 * k)}
        streakWidth={0.8}
        lenMin={8}
        lenMax={13}
        durationMs={1000 * speed}
        opacity={0.3 * look.streak}
        angleDeg={angle}
        color={p.rain}
        tail={p.rainTail}
        animate={animate}
      />
      <RainSheet
        W={W}
        H={H}
        seed={202}
        count={Math.round(18 * k)}
        streakWidth={1.1}
        lenMin={12}
        lenMax={19}
        durationMs={700 * speed}
        opacity={0.45 * look.streak}
        angleDeg={angle}
        color={p.rain}
        tail={p.rainTail}
        animate={animate}
      />
      {look.bigDrops ? (
        <RainSheet
          W={W}
          H={H}
          seed={303}
          count={Math.round(9 * k)}
          streakWidth={1.6}
          lenMin={18}
          lenMax={28}
          durationMs={480 * speed}
          opacity={0.6 * look.streak}
          angleDeg={angle}
          color={p.rain}
          tail={p.rainTail}
          animate={animate}
        />
      ) : null}

      {ripples.map((rp, i) => (
        <Ripple key={i} color={p.rain} animate={animate} {...rp} />
      ))}

      {clouds.map((spec, i) => (
        <DriftingCloud
          key={i}
          spec={spec}
          W={W}
          tone={stormTone}
          uid={`rc${i}`}
          animate={animate}
        />
      ))}

      {stormy ? (
        <Animated.View
          style={{
            position: "absolute",
            left: W * 0.5,
            top: H * 0.14,
            opacity: flash,
          }}
        >
          <Svg width={boltH * 0.46} height={boltH} viewBox="0 0 14 30">
            <Path
              d="M9 0 L2 16 L7 16 L4 30 L13 11 L8 11 Z"
              fill="#FFE27A"
              stroke="#E8B923"
              strokeWidth={0.6}
            />
          </Svg>
        </Animated.View>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* breezy                                                              */
/* ------------------------------------------------------------------ */

const LEAF_COLORS = ["#6F9A45", "#B9893A", "#8FB04F", "#C77B3A"] as const;

function WindStreak({
  W,
  y,
  length,
  seconds,
  phase,
  opacity,
  color,
  animate,
  id,
}: {
  W: number;
  y: number;
  length: number;
  seconds: number;
  phase: number;
  opacity: number;
  color: string;
  animate: boolean;
  id: string;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const x = animate ? travel(loop, -length - 2, W + 2) : phase * (W - length);
  return (
    <Animated.View
      style={{
        position: "absolute",
        top: y,
        left: 0,
        opacity,
        transform: [{ translateX: x }],
      }}
    >
      <Svg
        width={length}
        height={14}
        viewBox="0 0 160 16"
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={color} stopOpacity={0} />
            <Stop offset="0.5" stopColor={color} stopOpacity={0.95} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Path
          d="M2 9 C 30 2, 56 14, 88 8 S 134 3, 150 7 C 158 9, 160 14, 153 14"
          stroke={`url(#${id})`}
          strokeWidth={1.8}
          strokeLinecap="round"
          fill="none"
        />
      </Svg>
    </Animated.View>
  );
}

function Leaf({
  W,
  y,
  size,
  color,
  seconds,
  phase,
  animate,
}: {
  W: number;
  y: number;
  size: number;
  color: string;
  seconds: number;
  phase: number;
  animate: boolean;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const x = animate ? travel(loop, -size * 2 - 2, W + size + 2) : phase * W;
  const bob = loop.interpolate({
    inputRange: [0, 0.2, 0.45, 0.7, 1],
    outputRange: [0, -10, 8, -9, 0],
  });
  const spin = loop.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "540deg"],
  });
  return (
    <Animated.View
      style={{
        position: "absolute",
        top: y,
        left: 0,
        transform: [
          { translateX: x },
          { translateY: animate ? bob : 0 },
          { rotate: animate ? spin : "0deg" },
        ],
      }}
    >
      <Svg width={size} height={size * 0.6} viewBox="0 0 20 12">
        <Path d="M1 6 C 6 0, 14 0, 19 6 C 14 12, 6 12, 1 6 Z" fill={color} />
        <Path
          d="M2 6 L 18 6"
          stroke="#00000033"
          strokeWidth={0.8}
          strokeLinecap="round"
        />
      </Svg>
    </Animated.View>
  );
}

function BreezyLayer({
  W,
  H,
  p,
  windKmh,
  cloudPct,
  isDay,
  nightProgress,
  moonPhase,
  animate,
}: {
  W: number;
  H: number;
  p: Palette;
  windKmh: number;
  cloudPct: number;
  isDay: boolean;
  nightProgress: number;
  moonPhase: number;
  animate: boolean;
}) {
  const wind = clamp(windKmh, 12, 60);
  // stronger wind -> shorter loop time -> faster everything
  const cloudSeconds = clamp(1500 / wind, 20, 75);
  const streakSeconds = clamp(120 / wind, 2, 6);
  const leafSeconds = clamp(180 / wind, 3.2, 9);

  const clouds = React.useMemo(
    () =>
      buildClouds(
        19,
        4 + Math.round(clamp(cloudPct, 0, 100) / 50),
        W,
        H,
        cloudSeconds,
        [0.34, 0.5],
        upperSky(H),
      ),
    [W, H, cloudSeconds, cloudPct],
  );

  const streaks = React.useMemo(() => {
    const rand = rng(41);
    return Array.from({ length: 6 }, () => ({
      y: H * 0.06 + rand() * H * 0.84,
      length: W * (0.26 + rand() * 0.28),
      seconds: streakSeconds * (0.8 + rand() * 0.6),
      phase: rand(),
      opacity: 0.25 + rand() * 0.3,
    }));
  }, [W, H, streakSeconds]);

  const leaves = React.useMemo(() => {
    const rand = rng(53);
    return Array.from({ length: 7 }, (_, i) => ({
      y: H * (0.15 + rand() * 0.7),
      size: 9 + rand() * 6,
      color: LEAF_COLORS[i % LEAF_COLORS.length],
      seconds: leafSeconds * (0.8 + rand() * 0.7),
      phase: rand(),
    }));
  }, [H, leafSeconds]);

  return (
    <>
      {!isDay ? (
        <NightSky
          W={W}
          H={H}
          p={p}
          nightProgress={nightProgress}
          moonPhase={moonPhase}
          cloud={clamp(cloudPct / 100, 0, 1)}
          animate={animate}
          strength={0.8}
        />
      ) : null}
      {clouds.map((spec, i) => (
        <DriftingCloud
          key={i}
          spec={spec}
          W={W}
          tone={isDay ? p.fair : p.fairNight}
          uid={`bc${i}`}
          animate={animate}
        />
      ))}

      {streaks.map((s, i) => (
        <WindStreak
          key={i}
          W={W}
          id={`ws${i}`}
          color={p.wind}
          animate={animate}
          {...s}
        />
      ))}

      {leaves.map((l, i) => (
        <Leaf key={i} W={W} animate={animate} {...l} />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* root                                                                */
/* ------------------------------------------------------------------ */

function WeatherSkyBase({
  sky,
  dark = false,
  isDay = true,
  dayProgress = 0.85,
  nightProgress = 0.15,
  moonPhase = 0.5,
  cloudCoverPct = 0,
  windSpeedKmh = 0,
  rainChancePct = 60,
  rainIntensity,
  stormy = false,
  holiday = null,
}: WeatherSkyProps) {
  const reduceMotion = useReduceMotion();
  const animate = !reduceMotion;
  const palette = dark ? PALETTES.dark : PALETTES.light;
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  const [shown, setShown] = React.useState<SkyKind | null>(sky);
  const fade = React.useRef(new Animated.Value(sky ? 1 : 0)).current;

  // cross-fade when the sky changes (live forecast <-> preview)
  React.useEffect(() => {
    if (sky === shown) return;
    fade.stopAnimation();
    Animated.timing(fade, {
      toValue: 0,
      duration: shown ? 200 : 0,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      setShown(sky);
      if (sky) {
        Animated.timing(fade, {
          toValue: 1,
          duration: 500,
          useNativeDriver: true,
        }).start();
      }
    });
  }, [sky, shown, fade]);

  const onLayout = React.useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setSize((prev) =>
      Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1
        ? prev
        : { w: width, h: height },
    );
  }, []);

  const { w, h } = size;
  // A live report always has a real level. Previews (no report) fall back to
  // the rain chance; a thunderstorm is never lighter than "heavy".
  const baseIntensity: Exclude<RainIntensity, "none"> =
    rainIntensity && rainIntensity !== "none"
      ? rainIntensity
      : rainChancePct >= 85
        ? "heavy"
        : "moderate";
  const shownIntensity: Exclude<RainIntensity, "none"> =
    stormy && (baseIntensity === "light" || baseIntensity === "moderate")
      ? "heavy"
      : baseIntensity;
  return (
    <View
      pointerEvents="none"
      onLayout={onLayout}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}
    >
      {w > 0 && h > 0 && shown ? (
        <Animated.View
          key={shown}
          style={[StyleSheet.absoluteFill, { opacity: fade }]}
        >
          {shown === "sunny" ? (
            <SunnyLayer
              W={w}
              H={h}
              p={palette}
              isDay={isDay}
              dayProgress={dayProgress}
              nightProgress={nightProgress}
              moonPhase={moonPhase}
              cloudPct={cloudCoverPct}
              animate={animate}
            />
          ) : shown === "rainy" ? (
            <RainyLayer
              W={w}
              H={h}
              p={palette}
              intensity={shownIntensity}
              stormy={stormy}
              isDay={isDay}
              nightProgress={nightProgress}
              moonPhase={moonPhase}
              animate={animate}
            />
          ) : (
            <BreezyLayer
              W={w}
              H={h}
              p={palette}
              windKmh={windSpeedKmh}
              cloudPct={cloudCoverPct}
              isDay={isDay}
              nightProgress={nightProgress}
              moonPhase={moonPhase}
              animate={animate}
            />
          )}
        </Animated.View>
      ) : null}
      {w > 0 && h > 0 && holiday ? (
        <HolidayLayer
          key={holiday}
          kind={holiday}
          W={w}
          H={h}
          dark={dark}
          animate={animate}
        />
      ) : null}
    </View>
  );
}

export const WeatherSky = React.memo(WeatherSkyBase);