import React from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";

/** Shared animation helpers for the weather sky and the holiday layer. */

export const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

/** Small seeded PRNG so every layout is stable between renders. */
export function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function useReduceMotion() {
  const [reduce, setReduce] = React.useState(false);
  React.useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (alive) setReduce(value);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduce,
    );
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/**
 * 0 -> 1 linear loop on the native driver.
 *
 * `phase` (0-1) is where the FIRST pass starts, so objects that share a
 * look-alike loop are spread out instead of lined up. After that first pass
 * the value loops 0 -> 1 normally.
 *
 * When `durationMs` changes (wind speed or cloud cover updates) the loop
 * carries on from where it currently is instead of restarting from 0, so
 * nothing snaps back to its starting position.
 */
export function useLoop(durationMs: number, enabled: boolean, phase = 0) {
  const value = React.useRef(new Animated.Value(phase)).current;
  const started = React.useRef(false);
  React.useEffect(() => {
    if (!enabled) {
      value.setValue(0);
      return;
    }
    let cancelled = false;
    let running: Animated.CompositeAnimation | null = null;

    const run = (from: number) => {
      if (cancelled) return;
      const start = clamp(from, 0, 0.999);
      value.setValue(start);
      const rest = Animated.timing(value, {
        toValue: 1,
        duration: Math.max(1, durationMs * (1 - start)),
        easing: Easing.linear,
        useNativeDriver: true,
      });
      running = rest;
      rest.start(({ finished }) => {
        if (!finished || cancelled) return;
        value.setValue(0);
        const loop = Animated.loop(
          Animated.timing(value, {
            toValue: 1,
            duration: durationMs,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
        );
        running = loop;
        loop.start();
      });
    };

    if (!started.current) {
      started.current = true;
      run(phase);
    } else {
      value.stopAnimation((current) => run(current));
    }
    return () => {
      cancelled = true;
      running?.stop();
    };
  }, [value, durationMs, enabled, phase]);
  return value;
}

/**
 * Straight `from` -> `to` travel for one loop pass. Callers keep `from` and
 * `to` fully off-screen, so the jump back at the end of a pass is invisible.
 * (The old version squeezed a reverse sweep into 0.1% of the loop, which
 * showed as a cloud zipping back across the scene.)
 */
export function travel(
  v: Animated.Value,
  from: number,
  to: number,
): Animated.AnimatedInterpolation<number> {
  return v.interpolate({
    inputRange: [0, 1],
    outputRange: [from, to],
  });
}