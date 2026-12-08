import React from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  Path,
  Rect,
} from "react-native-svg";
import { clamp, useLoop, useReduceMotion } from "./sky-motion";

/**
 * Dashboard stat-tile illustrations: flat, no container box, one accent colour each, and the
 * accent itself IS the data. Colours come from one small palette that is
 * tuned for both light and dark cards, with no gradients or heavy shadows.
 *
 *   voltage    -> open dial; the arc fills to the reading
 *   power      -> bulb that fills with light as the watts rise
 *   footsteps  -> ring that fills toward the next milestone + footprints
 *   generation -> energy core with a soft pulse (optional progress ring)
 *
 * Everything glides to new values. Offline = faded, no idle motion.
 * "Reduce motion" snaps to the value.
 */

export type StatIllustrationKind =
  | "generation"
  | "voltage"
  | "power"
  | "footsteps";

type Props = {
  kind: StatIllustrationKind;
  size: number;
  /** Raw reading: volts, watts or step count. */
  value?: number | null;
  /** 0-1 progress ring for "generation" (optional). */
  progress?: number | null;
  /** Online / producing: full colour. Otherwise softly faded. */
  live?: boolean;
  dark?: boolean;
  /** Unique per instance so clip ids never clash. */
  uid: string;
};

/** [light mode, dark mode] accent for each stat. */
const ACCENT: Record<StatIllustrationKind, readonly [string, string]> = {
  generation: ["#16A34A", "#4ADE80"],
  voltage: ["#2563EB", "#60A5FA"],
  power: ["#F59E0B", "#FCD34D"],
  footsteps: ["#7C3AED", "#A78BFA"],
};

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

/* ------------------------------------------------------------------ */
/* helpers                                                              */
/* ------------------------------------------------------------------ */

const safe = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? n : 0;

const polar = (cx: number, cy: number, r: number, deg: number) => ({
  x: cx + r * Math.sin((deg * Math.PI) / 180),
  y: cy - r * Math.cos((deg * Math.PI) / 180),
});

const arcPath = (r: number, from: number, to: number) => {
  const a = polar(32, 32, r, from);
  const b = polar(32, 32, r, to);
  return `M${a.x.toFixed(2)} ${a.y.toFixed(2)} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
};

/** Value that glides to `target` (snaps when "reduce motion" is on). */
function useSmooth(target: number, reduce: boolean, ms = 800) {
  const v = React.useRef(new Animated.Value(target)).current;
  React.useEffect(() => {
    if (reduce) {
      v.setValue(target);
      return;
    }
    const a = Animated.timing(v, {
      toValue: target,
      duration: ms,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // drives SVG props
    });
    a.start();
    return () => a.stop();
  }, [v, target, reduce, ms]);
  return v;
}

/** Fades a progress stroke in only once there is something to show. */
const showFrom = (p: Animated.Value) =>
  p.interpolate({
    inputRange: [0, 0.012, 0.03],
    outputRange: [0, 0, 1],
    extrapolate: "clamp",
  });

/**
 * Dial / ring: a track plus a round-capped progress stroke.
 * `from` / `to` are degrees (0 = 12 o'clock, clockwise).
 */
function Dial({
  p,
  from,
  to,
  r,
  width,
  track,
  color,
}: {
  p: Animated.Value;
  from: number;
  to: number;
  r: number;
  width: number;
  track: string;
  color: string;
}) {
  const d = arcPath(r, from, to);
  const L = r * (((to - from) * Math.PI) / 180);
  return (
    <>
      <Path d={d} stroke={track} strokeWidth={width} strokeLinecap="round" fill="none" />
      <AnimatedPath
        d={d}
        stroke={color}
        strokeWidth={width}
        strokeLinecap="round"
        fill="none"
        strokeDasharray={[L + 1, L + 1]}
        strokeDashoffset={p.interpolate({ inputRange: [0, 1], outputRange: [L, 0] })}
        opacity={showFrom(p)}
      />
    </>
  );
}

/** Small dot that rides the tip of a Dial (rotates around the tile centre). */
function TipDot({
  p,
  from,
  to,
  r,
  color,
}: {
  p: Animated.Value;
  from: number;
  to: number;
  r: number;
  color: string;
}) {
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: showFrom(p),
          transform: [
            {
              rotate: p.interpolate({
                inputRange: [0, 1],
                outputRange: [`${from}deg`, `${to}deg`],
              }),
            },
          ],
        },
      ]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 64 64">
        <Circle cx={32} cy={32 - r} r={2.8} fill={color} />
        <Circle cx={32} cy={32 - r} r={1.2} fill="#FFFFFF" />
      </Svg>
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ */
/* voltage                                                              */
/* ------------------------------------------------------------------ */

const V_MAX = 300;
const V_FROM = -135;
const V_TO = 135;

function Voltage({
  p,
  color,
  track,
}: {
  p: Animated.Value;
  color: string;
  track: string;
}) {
  return (
    <>
      <Dial p={p} from={V_FROM} to={V_TO} r={22} width={6} track={track} color={color} />
      <Path
        d="M35 18.5 L25.5 33.5 L31.3 33.5 L29 45.5 L38.5 30 L32.7 30 Z"
        fill={color}
        stroke={color}
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* power: bulb that fills with light                                    */
/* ------------------------------------------------------------------ */

const GLASS = "M23 39 C15 32 16 14 32 11 C48 14 49 32 41 39 L41 43 L23 43 Z";

/** 0 (dark) -> 1 (full); saturates smoothly for big loads. */
const wattLevel = (w: number) => 1 - Math.exp(-Math.max(0, w) / 25);

function Power({
  id,
  level,
  color,
  track,
  muted,
}: {
  id: string;
  level: Animated.Value;
  color: string;
  track: string;
  muted: string;
}) {
  return (
    <>
      <Defs>
        <ClipPath id={`${id}-glass`}>
          <Path d={GLASS} />
        </ClipPath>
      </Defs>
      <Path d={GLASS} fill={track} />
      {/* light level rises inside the glass */}
      <G clipPath={`url(#${id}-glass)`}>
        <AnimatedRect
          x={10}
          width={44}
          y={level.interpolate({ inputRange: [0, 1], outputRange: [43, 10] })}
          height={level.interpolate({ inputRange: [0, 1], outputRange: [0, 33] })}
          fill={color}
        />
      </G>
      <Path d="M22.5 22 C22.5 18 25 15.5 28.5 14.5" stroke="#FFFFFF" strokeOpacity={0.7} strokeWidth={1.8} strokeLinecap="round" fill="none" />
      <Rect x={23} y={45} width={18} height={4.4} rx={2.2} fill={muted} />
      <Rect x={25} y={51} width={14} height={4.4} rx={2.2} fill={muted} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* footsteps                                                            */
/* ------------------------------------------------------------------ */

const MILESTONES = [
  0, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000,
  500000, 1000000,
];

/** Where `steps` sits between the previous and the next milestone (0-1). */
function milestoneProgress(steps: number) {
  const n = Math.max(0, Math.floor(steps));
  const i = MILESTONES.findIndex((m) => m > n);
  if (i === -1) return 1;
  const prev = MILESTONES[i - 1];
  const next = MILESTONES[i];
  return (n - prev) / (next - prev);
}

function Foot({
  x,
  y,
  rot,
  flip,
  color,
  opacity,
}: {
  x: number;
  y: number;
  rot: number;
  flip: boolean;
  color: string;
  opacity: number;
}) {
  const s = 0.62;
  return (
    <G
      transform={`translate(${x} ${y}) rotate(${rot}) scale(${flip ? -s : s}, ${s})`}
      fill={color}
      opacity={opacity}
    >
      <Ellipse cx={0} cy={-3} rx={6.4} ry={8.2} />
      <Path d="M-4.4 3 C-4 6, -3.6 7, -3.8 9 L3.8 9 C3.6 7, 4 6, 4.4 3 Z" />
      <Ellipse cx={0} cy={11.5} rx={4.3} ry={4.6} />
      <Circle cx={-5.2} cy={-10.6} r={2.1} />
      <Circle cx={-2.3} cy={-13.2} r={1.8} />
      <Circle cx={0.7} cy={-14} r={1.6} />
      <Circle cx={3.3} cy={-12.8} r={1.4} />
      <Circle cx={5.4} cy={-10.2} r={1.2} />
    </G>
  );
}

function Footsteps({
  ripple,
  color,
}: {
  ripple: Animated.Value;
  color: string;
}) {
  return (
    <>
      <AnimatedCircle
        cx={32}
        cy={32}
        r={ripple.interpolate({ inputRange: [0, 1], outputRange: [8, 20] })}
        stroke={color}
        strokeWidth={1.6}
        fill="none"
        opacity={ripple.interpolate({ inputRange: [0, 0.12, 1], outputRange: [0, 0.6, 0] })}
      />
      <Foot x={26} y={39.5} rot={-8} flip={false} color={color} opacity={0.5} />
      <Foot x={38.5} y={30} rot={8} flip color={color} opacity={1} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* generation                                                           */
/* ------------------------------------------------------------------ */

function Generation({
  loop,
  color,
}: {
  loop: Animated.Value;
  color: string;
}) {
  return (
    <>
      {/* one soft pulse that expands and fades */}
      <AnimatedCircle
        cx={32}
        cy={32}
        r={loop.interpolate({ inputRange: [0, 1], outputRange: [14, 26] })}
        stroke={color}
        strokeWidth={1.6}
        fill="none"
        opacity={loop.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.5, 0] })}
      />
      <Circle cx={32} cy={32} r={14} fill={color} />
      <Path
        d="M34.6 22.5 L26.5 33.2 L31.6 33.2 L29.6 41.5 L37.7 30.5 L32.6 30.5 Z"
        fill="#FFFFFF"
        stroke="#FFFFFF"
        strokeWidth={0.8}
        strokeLinejoin="round"
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* root                                                                 */
/* ------------------------------------------------------------------ */

export const StatIllustration = React.memo(function StatIllustration({
  kind,
  size,
  value = 0,
  progress = null,
  live = true,
  dark = false,
  uid,
}: Props) {
  const id = `si-${uid}`;
  const color = ACCENT[kind][dark ? 1 : 0];
  const reduce = useReduceMotion();
  const v = safe(value);

  // each reading glides to its target
  const volts = useSmooth(clamp(v / V_MAX, 0, 1), reduce);
  const watts = useSmooth(wattLevel(v), reduce);
  const steps = useSmooth(milestoneProgress(v), reduce, 900);
  const gen = useSmooth(clamp(safe(progress), 0, 1), reduce, 900);

  const pulse = useLoop(2600, live && !reduce && kind === "generation");

  // footstep ripple fires whenever the count goes up
  const stepRipple = React.useRef(new Animated.Value(1)).current;
  const lastSteps = React.useRef(v);
  React.useEffect(() => {
    if (kind !== "footsteps") return;
    if (v > lastSteps.current && !reduce) {
      stepRipple.setValue(0);
      Animated.timing(stepRipple, {
        toValue: 1,
        duration: 1000,
        easing: Easing.out(Easing.quad),
        useNativeDriver: false,
      }).start();
    }
    lastSteps.current = v;
  }, [kind, v, reduce, stepRipple]);

  // theme-aware neutrals
  const track = dark ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.1)";
  const muted = dark ? "rgba(255,255,255,0.38)" : "rgba(15,23,42,0.3)";
  const showGenRing = kind === "generation" && progress !== null && progress !== undefined;

  return (
    <View style={{ width: size, height: size, opacity: live ? 1 : 0.55 }}>
      <Svg width={size} height={size} viewBox="0 0 64 64">
        {kind === "voltage" ? (
          <Voltage p={volts} color={color} track={track} />
        ) : kind === "power" ? (
          <Power id={id} level={watts} color={color} track={track} muted={muted} />
        ) : kind === "footsteps" ? (
          <>
            <Dial p={steps} from={0} to={359.9} r={25} width={5} track={track} color={color} />
            <Footsteps ripple={stepRipple} color={color} />
          </>
        ) : (
          <>
            {showGenRing ? (
              <Dial p={gen} from={0} to={359.9} r={25} width={5} track={track} color={color} />
            ) : null}
            <Generation loop={pulse} color={color} />
          </>
        )}
      </Svg>

      {kind === "voltage" ? (
        <TipDot p={volts} from={V_FROM} to={V_TO} r={22} color={color} />
      ) : null}
      {kind === "footsteps" ? (
        <TipDot p={steps} from={0} to={359.9} r={25} color={color} />
      ) : null}
      {showGenRing ? (
        <TipDot p={gen} from={0} to={359.9} r={25} color={color} />
      ) : null}
    </View>
  );
});