import React from "react";
import { Animated, StyleSheet, View } from "react-native";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import type { HolidayKind } from "../../lib/holidays";
import { clamp, rng, travel, useLoop } from "./sky-motion";

/**
 * Holiday decorations drawn over the tile scene (inside WeatherSky).
 * Same rules as the weather layer: small, translucent, native-driver
 * animations, touches pass through, and a still frame for "reduce motion".
 *
 * Each holiday now has a recognisable "hero" prop plus ambient motion:
 *   christmas  -> snowfall + string lights along the top edge. The trees
 *                 themselves are drawn INSIDE the scene (tile-heat-scene,
 *                 `holiday="christmas"`), so nothing here covers the scene.
 *   newyear    -> rockets that launch then burst, sparkles, champagne flutes,
 *                 confetti
 *   valentines -> beating heart with a cupid arrow, glossy floating hearts,
 *                 rose petals, sparkles
 *   halloween  -> full moon, glowing jack-o'-lantern, ghosts, a dangling
 *                 spider, bats, embers
 */

export type HolidayLayerProps = {
  kind: HolidayKind;
  W: number;
  H: number;
  dark: boolean;
  animate: boolean;
};

/* ------------------------------------------------------------------ */
/* shared helpers                                                       */
/* ------------------------------------------------------------------ */

/** 4-point twinkle that fades and breathes. */
function Sparkle({
  x,
  y,
  size,
  seconds,
  phase,
  color,
  animate,
}: {
  x: number;
  y: number;
  size: number;
  seconds: number;
  phase: number;
  color: string;
  animate: boolean;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const opacity = animate
    ? loop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 1, 0] })
    : 0.7;
  const scale = animate
    ? loop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.4, 1, 0.4] })
    : 0.8;
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: x - size / 2,
        top: y - size / 2,
        opacity,
        transform: [{ scale }],
      }}
    >
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Path
          d="M12 0 Q13 11 24 12 Q13 13 12 24 Q11 13 0 12 Q11 11 12 0 Z"
          fill={color}
        />
      </Svg>
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ */
/* generic faller: snow, confetti, hearts, embers                      */
/* ------------------------------------------------------------------ */

function Faller({
  H,
  x,
  size,
  seconds,
  phase,
  drift,
  rise = false,
  rotateFrom = 0,
  rotateTo = 0,
  opacity,
  animate,
  children,
}: {
  H: number;
  x: number;
  size: number;
  seconds: number;
  phase: number;
  drift: number;
  rise?: boolean;
  rotateFrom?: number;
  rotateTo?: number;
  opacity: number;
  animate: boolean;
  children: React.ReactNode;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const y = animate
    ? rise
      ? travel(loop, H + size, -size * 2)
      : travel(loop, -size * 2, H + size)
    : phase * H;
  const sway = loop.interpolate({
    inputRange: [0, 0.25, 0.5, 0.75, 1],
    outputRange: [0, drift, 0, -drift, 0],
  });
  const rot = loop.interpolate({
    inputRange: [0, 1],
    outputRange: [`${rotateFrom}deg`, `${rotateTo}deg`],
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: x,
        top: 0,
        opacity,
        transform: [
          { translateY: y },
          { translateX: animate ? sway : 0 },
          { rotate: animate ? rot : "0deg" },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ */
/* christmas: snowfall + twinkling string lights                       */
/* ------------------------------------------------------------------ */

const XMAS_COLORS = ["#FF4D5A", "#FFD23F", "#3DDC84", "#4DA3FF"] as const;

function ChristmasLayer({ W, H, dark, animate }: HolidayLayerProps) {
  const flakes = React.useMemo(() => {
    const rand = rng(1225);
    return Array.from({ length: 24 }, () => ({
      x: rand() * W,
      size: 2 + rand() * 3.2,
      seconds: 7 + rand() * 7,
      phase: rand(),
      drift: 4 + rand() * 9,
      opacity: 0.45 + rand() * 0.4,
    }));
  }, [W]);

  const lightsH = clamp(H * 0.1, 18, 30);
  const swags = Math.max(3, Math.round(W / 70));
  const bulbs = React.useMemo(() => {
    const sw = W / swags;
    const sag = lightsH * 0.5;
    const out: { x: number; y: number; color: string; group: number }[] = [];
    let n = 0;
    for (let i = 0; i < swags; i += 1) {
      const x0 = i * sw;
      const x1 = x0 + sw;
      const cx = (x0 + x1) / 2;
      const y0 = 3;
      const cy = y0 + sag * 2;
      for (const t of [0.2, 0.4, 0.6, 0.8]) {
        const a = (1 - t) * (1 - t);
        const b = 2 * (1 - t) * t;
        const c = t * t;
        out.push({
          x: a * x0 + b * cx + c * x1,
          y: a * y0 + b * cy + c * y0,
          color: XMAS_COLORS[n % XMAS_COLORS.length],
          group: n % 2,
        });
        n += 1;
      }
    }
    return out;
  }, [W, swags, lightsH]);

  const wire = dark ? "rgba(255,255,255,0.3)" : "rgba(10,42,74,0.28)";
  const twinkleA = useLoop(1700, animate);
  const twinkleB = useLoop(2300, animate);
  const flake = dark ? "#FFFFFF" : "#9EC3EE";

  const wirePath = React.useMemo(() => {
    const sw = W / swags;
    const sag = lightsH * 0.5;
    let d = "";
    for (let i = 0; i < swags; i += 1) {
      const x0 = i * sw;
      d += `M${x0} 3 Q${x0 + sw / 2} ${3 + sag * 2} ${x0 + sw} 3 `;
    }
    return d;
  }, [W, swags, lightsH]);

  return (
    <>
      {flakes.map((f, i) => (
        <Faller
          key={i}
          H={H}
          x={f.x}
          size={f.size}
          seconds={f.seconds}
          phase={f.phase}
          drift={f.drift}
          opacity={f.opacity}
          animate={animate}
        >
          <View
            style={{
              width: f.size,
              height: f.size,
              borderRadius: f.size,
              backgroundColor: flake,
            }}
          />
        </Faller>
      ))}

      <Svg
        pointerEvents="none"
        width={W}
        height={lightsH + 6}
        style={{ position: "absolute", top: 0, left: 0 }}
      >
        <Path d={wirePath} stroke={wire} strokeWidth={1} fill="none" />
      </Svg>
      {[0, 1].map((group) => (
        <Animated.View
          key={group}
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              opacity: (group === 0 ? twinkleA : twinkleB).interpolate({
                inputRange: [0, 0.5, 1],
                outputRange: animate ? [0.45, 1, 0.45] : [0.9, 0.9, 0.9],
              }),
            },
          ]}
        >
          <Svg width={W} height={lightsH + 12}>
            {bulbs
              .filter((b) => b.group === group)
              .map((b, i) => (
                <React.Fragment key={i}>
                  <Circle cx={b.x} cy={b.y + 3} r={5.5} fill={b.color} opacity={0.22} />
                  <Circle cx={b.x} cy={b.y + 3} r={2.4} fill={b.color} />
                </React.Fragment>
              ))}
          </Svg>
        </Animated.View>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* new year: rockets + fireworks + sparkles + champagne + confetti     */
/* ------------------------------------------------------------------ */

const FIREWORK_COLORS = ["#FFD23F", "#FF5C8A", "#4DD0FF", "#8CFF6A", "#FF9A3C"] as const;

/**
 * One loop pass: a rocket streaks up (0 - 0.24), then bursts, expands and
 * fades with a white inner ring (0.24 - 1).
 */
function Firework({
  x,
  y,
  radius,
  color,
  seconds,
  phase,
  animate,
}: {
  x: number;
  y: number;
  radius: number;
  color: string;
  seconds: number;
  phase: number;
  animate: boolean;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const rays = React.useMemo(
    () =>
      Array.from({ length: 20 }, (_, i) => {
        const a = (i / 20) * Math.PI * 2;
        const len = i % 2 === 0 ? radius : radius * 0.72;
        return {
          x1: Math.cos(a) * radius * 0.35,
          y1: Math.sin(a) * radius * 0.35,
          x2: Math.cos(a) * len,
          y2: Math.sin(a) * len,
          long: i % 2 === 0,
        };
      }),
    [radius],
  );
  const size = radius * 2 + 6;
  const rise = clamp(radius * 2.2, 40, 90);

  const scale = animate
    ? loop.interpolate({ inputRange: [0, 0.24, 1], outputRange: [0.1, 0.2, 1] })
    : 0.8;
  const burstOpacity = animate
    ? loop.interpolate({
        inputRange: [0, 0.22, 0.28, 0.65, 1],
        outputRange: [0, 0, 1, 0.7, 0],
      })
    : 0.7;
  const rocketY = loop.interpolate({
    inputRange: [0, 0.24, 1],
    outputRange: [rise, 0, 0],
  });
  const rocketOpacity = loop.interpolate({
    inputRange: [0, 0.03, 0.2, 0.25, 1],
    outputRange: [0, 1, 1, 0, 0],
  });

  return (
    <>
      {animate ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: x - 1,
            top: y - 7,
            width: 2,
            height: 14,
            borderRadius: 1,
            backgroundColor: color,
            opacity: rocketOpacity,
            transform: [{ translateY: rocketY }],
          }}
        />
      ) : null}
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x - size / 2,
          top: y - size / 2,
          opacity: burstOpacity,
          transform: [{ scale }],
        }}
      >
        <Svg width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}>
          {rays.map((r, i) => (
            <React.Fragment key={i}>
              <Line
                x1={r.x1}
                y1={r.y1}
                x2={r.x2}
                y2={r.y2}
                stroke={r.long ? color : "#FFFFFF"}
                strokeWidth={r.long ? 1.4 : 1}
                strokeLinecap="round"
                strokeOpacity={r.long ? 0.95 : 0.7}
              />
              <Circle cx={r.x2} cy={r.y2} r={r.long ? 1.8 : 1.2} fill={r.long ? color : "#FFFFFF"} />
            </React.Fragment>
          ))}
          <Circle cx={0} cy={0} r={radius * 0.18} fill="#FFFFFF" opacity={0.9} />
        </Svg>
      </Animated.View>
    </>
  );
}

function ChampagneToast({
  W,
  H,
  animate,
}: {
  W: number;
  H: number;
  animate: boolean;
}) {
  const gh = clamp(H * 0.42, 28, 60);
  const gw = (gh * 60) / 56;
  const left = W - gw - 10;
  const top = H - gh - 2;

  const flute = (tx: number, rot: number) => (
    <G transform={`translate(${tx} 54) rotate(${rot})`}>
      <Ellipse cx={0} cy={0} rx={7} ry={1.6} fill="#D9B25F" />
      <Rect x={-0.9} y={-15} width={1.8} height={15} fill="#E8D6A0" />
      <Path
        d="M-6 -46 L6 -46 L4.5 -22 Q0 -14 -4.5 -22 Z"
        fill="rgba(255,255,255,0.28)"
        stroke="#FFFFFF"
        strokeOpacity={0.7}
        strokeWidth={0.8}
      />
      <Path
        d="M-5.6 -40 L5.6 -40 L4.3 -22.5 Q0 -15.5 -4.3 -22.5 Z"
        fill="#F6D77A"
        opacity={0.9}
      />
      <Circle cx={-1.5} cy={-28} r={0.8} fill="#FFFFFF" opacity={0.9} />
      <Circle cx={1.5} cy={-33} r={0.8} fill="#FFFFFF" opacity={0.9} />
      <Circle cx={0} cy={-24} r={0.7} fill="#FFFFFF" opacity={0.9} />
    </G>
  );

  return (
    <>
      <View
        pointerEvents="none"
        style={{ position: "absolute", left, top, width: gw, height: gh }}
      >
        <Svg width={gw} height={gh} viewBox="0 0 60 56">
          {flute(20, 14)}
          {flute(40, -14)}
        </Svg>
      </View>
      <Sparkle
        x={left + gw * 0.5}
        y={top + gh * 0.04}
        size={clamp(gh * 0.34, 10, 20)}
        seconds={1.6}
        phase={0.2}
        color="#FFF1B0"
        animate={animate}
      />
    </>
  );
}

function NewYearLayer({ W, H, animate }: HolidayLayerProps) {
  const bursts = React.useMemo(() => {
    const rand = rng(2027);
    return Array.from({ length: 4 }, (_, i) => ({
      x: W * (0.16 + i * 0.22 + rand() * 0.06),
      y: H * (0.14 + rand() * 0.26),
      radius: clamp(Math.min(W, H) * (0.12 + rand() * 0.05), 22, 46),
      color: FIREWORK_COLORS[i % FIREWORK_COLORS.length],
      seconds: 3.8 + rand() * 1.8,
      phase: rand(),
    }));
  }, [W, H]);

  const sparkles = React.useMemo(() => {
    const rand = rng(77);
    return Array.from({ length: 9 }, (_, i) => ({
      x: rand() * W,
      y: rand() * H * 0.85,
      size: 7 + rand() * 8,
      seconds: 1.8 + rand() * 1.8,
      phase: rand(),
      color: i % 2 === 0 ? "#FFE27A" : "#FFFFFF",
    }));
  }, [W, H]);

  const confetti = React.useMemo(() => {
    const rand = rng(101);
    return Array.from({ length: 18 }, (_, i) => ({
      x: rand() * W,
      w: 3 + rand() * 3,
      h: 5 + rand() * 4,
      color: FIREWORK_COLORS[i % FIREWORK_COLORS.length],
      seconds: 5 + rand() * 5,
      phase: rand(),
      drift: 6 + rand() * 10,
      spin: 360 + rand() * 360,
    }));
  }, [W]);

  return (
    <>
      {bursts.map((b, i) => (
        <Firework key={i} animate={animate} {...b} />
      ))}
      {sparkles.map((s, i) => (
        <Sparkle key={i} animate={animate} {...s} />
      ))}
      <ChampagneToast W={W} H={H} animate={animate} />
      {confetti.map((c, i) => (
        <Faller
          key={i}
          H={H}
          x={c.x}
          size={c.h}
          seconds={c.seconds}
          phase={c.phase}
          drift={c.drift}
          rotateTo={c.spin}
          opacity={0.8}
          animate={animate}
        >
          <View style={{ width: c.w, height: c.h, backgroundColor: c.color, borderRadius: 1 }} />
        </Faller>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* valentine's: beating heart + cupid arrow, glossy hearts, petals     */
/* ------------------------------------------------------------------ */

const HEART_COLORS = ["#FF5C8A", "#FF8FB1", "#E63E6D", "#FFB3C7"] as const;
const HEART_PATH = "M11 19 C -3 9, 3 -2, 11 5 C 19 -2, 25 9, 11 19 Z";

function BeatingHeart({ W, H, animate }: { W: number; H: number; animate: boolean }) {
  const beat = useLoop(1400, animate);
  const bw = clamp(H * 0.45, 34, 64);
  const bh = (bw * 56) / 64;
  const scale = animate
    ? beat.interpolate({
        inputRange: [0, 0.14, 0.28, 0.42, 1],
        outputRange: [1, 1.14, 1, 1.09, 1],
      })
    : 1;
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: W - bw - 10,
        top: H - bh - 6,
        width: bw,
        height: bh,
        opacity: 0.92,
        transform: [{ scale }],
      }}
    >
      <Svg width={bw} height={bh} viewBox="0 0 64 56">
        <Defs>
          <LinearGradient id="loveHeart" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#FF6F96" />
            <Stop offset="1" stopColor="#D0204F" />
          </LinearGradient>
        </Defs>
        <G transform="translate(7 2) scale(2.3)">
          <Path d={HEART_PATH} fill="url(#loveHeart)" />
          <Ellipse
            cx={6.5}
            cy={5.6}
            rx={2.6}
            ry={1.3}
            fill="#FFFFFF"
            opacity={0.4}
            transform="rotate(-35 6.5 5.6)"
          />
        </G>
        {/* cupid arrow */}
        <Line x1={9} y1={46} x2={55} y2={8.5} stroke="#8B5E3C" strokeWidth={2} strokeLinecap="round" />
        <Polygon points="61,3.5 57.6,10.4 53.6,5.4" fill="#C9CED8" />
        <Line x1={9} y1={46} x2={3} y2={47.5} stroke="#FFE0E8" strokeWidth={2} strokeLinecap="round" />
        <Line x1={9} y1={46} x2={7} y2={52} stroke="#FFE0E8" strokeWidth={2} strokeLinecap="round" />
        <Line x1={13.5} y1={42.3} x2={7.5} y2={43.8} stroke="#FFE0E8" strokeWidth={2} strokeLinecap="round" />
        <Line x1={13.5} y1={42.3} x2={11.5} y2={48.3} stroke="#FFE0E8" strokeWidth={2} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

function ValentinesLayer({ W, H, animate }: HolidayLayerProps) {
  const hearts = React.useMemo(() => {
    const rand = rng(214);
    return Array.from({ length: 9 }, (_, i) => ({
      x: rand() * (W - 20),
      size: 10 + rand() * 9,
      color: HEART_COLORS[i % HEART_COLORS.length],
      seconds: 6 + rand() * 6,
      phase: rand(),
      drift: 6 + rand() * 12,
      tilt: 8 + rand() * 14,
      opacity: 0.5 + rand() * 0.35,
    }));
  }, [W]);

  const petals = React.useMemo(() => {
    const rand = rng(1402);
    return Array.from({ length: 8 }, () => ({
      x: rand() * W,
      size: 7 + rand() * 5,
      seconds: 7 + rand() * 6,
      phase: rand(),
      drift: 8 + rand() * 12,
      spin: 200 + rand() * 280,
      color: rand() > 0.5 ? "#D6204F" : "#B3123E",
    }));
  }, [W]);

  const sparkles = React.useMemo(() => {
    const rand = rng(2142);
    return Array.from({ length: 6 }, (_, i) => ({
      x: rand() * W,
      y: rand() * H * 0.8,
      size: 6 + rand() * 6,
      seconds: 2 + rand() * 1.8,
      phase: rand(),
      color: i % 2 === 0 ? "#FFE0E8" : "#FFFFFF",
    }));
  }, [W, H]);

  return (
    <>
      {sparkles.map((s, i) => (
        <Sparkle key={i} animate={animate} {...s} />
      ))}
      <BeatingHeart W={W} H={H} animate={animate} />
      {petals.map((p, i) => (
        <Faller
          key={`p${i}`}
          H={H}
          x={p.x}
          size={p.size}
          seconds={p.seconds}
          phase={p.phase}
          drift={p.drift}
          rotateTo={p.spin}
          opacity={0.8}
          animate={animate}
        >
          <Svg width={p.size * 0.8} height={p.size} viewBox="0 0 10 12">
            <Path d="M5 0 C 10 3, 10 9, 5 12 C 0 9, 0 3, 5 0 Z" fill={p.color} />
            <Path d="M5 2 L5 10" stroke="#FFFFFF" strokeOpacity={0.25} strokeWidth={0.6} />
          </Svg>
        </Faller>
      ))}
      {hearts.map((h, i) => (
        <Faller
          key={i}
          H={H}
          x={h.x}
          size={h.size}
          seconds={h.seconds}
          phase={h.phase}
          drift={h.drift}
          rise
          rotateFrom={-h.tilt}
          rotateTo={h.tilt}
          opacity={h.opacity}
          animate={animate}
        >
          <Svg width={h.size} height={h.size * 0.9} viewBox="0 0 22 20">
            <Path d={HEART_PATH} fill={h.color} />
            <Ellipse
              cx={6.5}
              cy={5.6}
              rx={2.6}
              ry={1.3}
              fill="#FFFFFF"
              opacity={0.45}
              transform="rotate(-35 6.5 5.6)"
            />
          </Svg>
        </Faller>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* halloween: moon, jack-o'-lantern, ghosts, spider, bats, embers      */
/* ------------------------------------------------------------------ */

function Bat({
  W,
  y,
  size,
  seconds,
  phase,
  color,
  animate,
}: {
  W: number;
  y: number;
  size: number;
  seconds: number;
  phase: number;
  color: string;
  animate: boolean;
}) {
  const loop = useLoop(seconds * 1000, animate, phase);
  const flap = useLoop(520, animate);
  const x = animate ? travel(loop, W + size, -size * 2) : phase * W;
  const bob = loop.interpolate({
    inputRange: [0, 0.25, 0.5, 0.75, 1],
    outputRange: [0, -9, 4, -7, 0],
  });
  const scaleY = flap.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [1, 0.45, 1],
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: y,
        left: 0,
        opacity: 0.8,
        transform: [{ translateX: x }, { translateY: animate ? bob : 0 }],
      }}
    >
      <Animated.View style={{ transform: [{ scaleY: animate ? scaleY : 1 }] }}>
        <Svg width={size} height={size * 0.5} viewBox="0 0 24 12">
          <Path
            d="M12 5 C 10 1, 6 1, 0 4 C 3 4.5, 4 6.5, 5 9 C 6 7, 8 7, 9 9 C 10 8, 11 8, 12 9 C 13 8, 14 8, 15 9 C 16 7, 18 7, 19 9 C 20 6.5, 21 4.5, 24 4 C 18 1, 14 1, 12 5 Z"
            fill={color}
          />
        </Svg>
      </Animated.View>
    </Animated.View>
  );
}

function Moon({ W, H }: { W: number; H: number }) {
  const m = clamp(H * 0.4, 32, 60);
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: W - m - 8, top: 4, width: m, height: m }}
    >
      <Svg width={m} height={m} viewBox="0 0 60 60">
        <Defs>
          <RadialGradient id="moonGlow" cx="50%" cy="50%" r="50%">
            <Stop offset="0.35" stopColor="#FFF3C4" stopOpacity={0.5} />
            <Stop offset="1" stopColor="#FFF3C4" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={30} cy={30} r={29} fill="url(#moonGlow)" />
        <Circle cx={30} cy={30} r={13} fill="#F6E9B4" stroke="#D9C477" strokeWidth={0.6} />
        <Circle cx={25} cy={26} r={3.2} fill="#D9C98A" opacity={0.6} />
        <Circle cx={35} cy={34} r={2.4} fill="#D9C98A" opacity={0.6} />
        <Circle cx={33} cy={24} r={1.6} fill="#D9C98A" opacity={0.6} />
        <Circle cx={26} cy={36} r={1.4} fill="#D9C98A" opacity={0.6} />
      </Svg>
    </View>
  );
}

const PUMPKIN_FACE = {
  eyes: ["17,27 25,27 21,19", "35,27 43,27 39,19"],
  nose: "30,30 27,36 33,36",
  mouth: "M17 38 L22 41 L26 38 L30 42 L34 38 L38 41 L43 38 Q30 50 17 38 Z",
};

function Pumpkin({ H, animate }: { H: number; animate: boolean }) {
  const flicker = useLoop(1800, animate);
  const pw = clamp(H * 0.42, 32, 60);
  const ph = (pw * 52) / 60;
  const opacity = flicker.interpolate({
    inputRange: [0, 0.2, 0.4, 0.6, 0.8, 1],
    outputRange: animate ? [0.85, 1, 0.7, 1, 0.8, 0.85] : [1, 1, 1, 1, 1, 1],
  });
  const box = { position: "absolute" as const, left: 8, top: H - ph - 2, width: pw, height: ph };
  return (
    <>
      <View pointerEvents="none" style={box}>
        <Svg width={pw} height={ph} viewBox="0 0 60 52">
          <Ellipse cx={30} cy={30} rx={26} ry={20} fill="#D9650F" />
          <Ellipse cx={19} cy={30} rx={14} ry={19.2} fill="#EE7F22" />
          <Ellipse cx={41} cy={30} rx={14} ry={19.2} fill="#EE7F22" />
          <Ellipse cx={30} cy={30} rx={10} ry={19.6} fill="#F79A3A" />
          <Path d="M20 12 Q15 30 20 48" stroke="#A8480C" strokeWidth={1} opacity={0.55} fill="none" />
          <Path d="M40 12 Q45 30 40 48" stroke="#A8480C" strokeWidth={1} opacity={0.55} fill="none" />
          <Path d="M27 11 Q28 3 33 2 L36 5 Q32 6 33 11 Z" fill="#5B6B2B" />
          {PUMPKIN_FACE.eyes.map((p, i) => (
            <Polygon key={i} points={p} fill="#3A1A05" />
          ))}
          <Polygon points={PUMPKIN_FACE.nose} fill="#3A1A05" />
          <Path d={PUMPKIN_FACE.mouth} fill="#3A1A05" />
        </Svg>
      </View>
      <Animated.View pointerEvents="none" style={[box, { opacity }]}>
        <Svg width={pw} height={ph} viewBox="0 0 60 52">
          <Defs>
            <RadialGradient id="pumpkinGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor="#FFB52E" stopOpacity={0.55} />
              <Stop offset="1" stopColor="#FFB52E" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={30} cy={32} r={29} fill="url(#pumpkinGlow)" />
          {PUMPKIN_FACE.eyes.map((p, i) => (
            <Polygon key={i} points={p} fill="#FFD23F" />
          ))}
          <Polygon points={PUMPKIN_FACE.nose} fill="#FFD23F" />
          <Path d={PUMPKIN_FACE.mouth} fill="#FFD23F" />
        </Svg>
      </Animated.View>
    </>
  );
}

function Spider({
  x,
  color,
  animate,
}: {
  x: number;
  color: string;
  animate: boolean;
}) {
  const L = 34;
  const loop = useLoop(3200, animate);
  const dy = animate
    ? loop.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 12, 0] })
    : 0;
  const legs: Array<[number, number]> = [
    [1, 1],
    [0, 6],
    [1, 11],
    [3, 13],
  ];
  const cy = L + 6;
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: x,
        top: -16,
        opacity: 0.9,
        transform: [{ translateY: dy }],
      }}
    >
      <Svg width={16} height={L + 16}>
        <Line x1={8} y1={0} x2={8} y2={cy} stroke={color} strokeOpacity={0.55} strokeWidth={0.8} />
        {legs.map(([lx, ly], i) => (
          <React.Fragment key={i}>
            <Path d={`M8 ${cy} L${lx} ${L + ly - 2} L${lx} ${L + ly + 1}`} stroke={color} strokeWidth={1} fill="none" />
            <Path d={`M8 ${cy} L${16 - lx} ${L + ly - 2} L${16 - lx} ${L + ly + 1}`} stroke={color} strokeWidth={1} fill="none" />
          </React.Fragment>
        ))}
        <Ellipse cx={8} cy={cy} rx={4} ry={4.6} fill={color} />
        <Circle cx={6.6} cy={cy - 1.2} r={0.8} fill="#FF4D4D" />
        <Circle cx={9.4} cy={cy - 1.2} r={0.8} fill="#FF4D4D" />
      </Svg>
    </Animated.View>
  );
}

function HalloweenLayer({ W, H, dark, animate }: HolidayLayerProps) {
  const batColor = dark ? "#C9A7FF" : "#4B2A7A";
  const bats = React.useMemo(() => {
    const rand = rng(1031);
    return Array.from({ length: 3 }, () => ({
      y: H * (0.06 + rand() * 0.34),
      size: 18 + rand() * 12,
      seconds: 9 + rand() * 6,
      phase: rand(),
    }));
  }, [H]);
  const embers = React.useMemo(() => {
    const rand = rng(666);
    return Array.from({ length: 12 }, (_, i) => ({
      x: rand() * W,
      size: 2 + rand() * 2.5,
      color: i % 3 === 0 ? "#9B6BE8" : "#FF8A2B",
      seconds: 6 + rand() * 6,
      phase: rand(),
      drift: 5 + rand() * 9,
    }));
  }, [W]);
  const ghosts = React.useMemo(() => {
    const rand = rng(3110);
    return Array.from({ length: 2 }, () => ({
      x: W * (0.25 + rand() * 0.45),
      size: 20 + rand() * 6,
      seconds: 11 + rand() * 5,
      phase: rand(),
      drift: 10 + rand() * 8,
    }));
  }, [W]);

  return (
    <>
      <Moon W={W} H={H} />
      {ghosts.map((g, i) => (
        <Faller
          key={`g${i}`}
          H={H}
          x={g.x}
          size={g.size}
          seconds={g.seconds}
          phase={g.phase}
          drift={g.drift}
          rise
          opacity={0.55}
          animate={animate}
        >
          <Svg width={g.size} height={g.size * (28 / 24)} viewBox="0 0 24 28">
            <Path
              d="M2 26 L2 12 C2 5, 7 1, 12 1 C17 1, 22 5, 22 12 L22 26 L18.5 23 L15 26 L12 23 L9 26 L5.5 23 Z"
              fill={dark ? "#FFFFFF" : "#F3EEFF"}
              stroke="#B9A8E6"
              strokeWidth={0.7}
            />
            <Ellipse cx={8.5} cy={12} rx={1.7} ry={2.4} fill="#2B1B4A" />
            <Ellipse cx={15.5} cy={12} rx={1.7} ry={2.4} fill="#2B1B4A" />
            <Ellipse cx={12} cy={17.5} rx={1.6} ry={2.2} fill="#2B1B4A" />
          </Svg>
        </Faller>
      ))}
      {embers.map((e, i) => (
        <Faller
          key={i}
          H={H}
          x={e.x}
          size={e.size}
          seconds={e.seconds}
          phase={e.phase}
          drift={e.drift}
          rise
          opacity={0.7}
          animate={animate}
        >
          <View
            style={{
              width: e.size,
              height: e.size,
              borderRadius: e.size,
              backgroundColor: e.color,
            }}
          />
        </Faller>
      ))}
      <Pumpkin H={H} animate={animate} />
      <Spider x={W * 0.52} color={dark ? "#C9A7FF" : "#2A1745"} animate={animate} />
      {bats.map((b, i) => (
        <Bat key={i} W={W} color={batColor} animate={animate} {...b} />
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* root                                                                 */
/* ------------------------------------------------------------------ */

export const HolidayLayer = React.memo(function HolidayLayer(
  props: HolidayLayerProps,
) {
  switch (props.kind) {
    case "christmas":
      return <ChristmasLayer {...props} />;
    case "newyear":
      return <NewYearLayer {...props} />;
    case "valentines":
      return <ValentinesLayer {...props} />;
    case "halloween":
      return <HalloweenLayer {...props} />;
    default:
      return null;
  }
});