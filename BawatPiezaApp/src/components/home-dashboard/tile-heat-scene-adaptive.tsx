import React from "react";
import { TileHeatScene as SvgTileHeatScene } from "./tile-heat-scene";

type SceneProps = React.ComponentProps<typeof SvgTileHeatScene>;

function sameList<T>(a?: readonly T[], b?: readonly T[]) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function sameTilePlacements(
  a?: SceneProps["tilePlacements"],
  b?: SceneProps["tilePlacements"],
) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every(
    (placement, index) =>
      placement.col === b[index].col &&
      placement.row === b[index].row &&
      placement.half === b[index].half,
  );
}

function sameCallouts(a?: SceneProps["callouts"], b?: SceneProps["callouts"]) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (["tiles", "battery", "grid", "home"] as const).every(
    (k) =>
      a[k].label === b[k].label &&
      a[k].value === b[k].value &&
      a[k].sub === b[k].sub &&
      a[k].tone === b[k].tone,
  );
}

const roundOrNull = (value: number | null | undefined) =>
  value === null || value === undefined ? null : Math.round(value);

/**
 * The dashboard re-renders on every telemetry packet and builds fresh
 * `bulbs` / `roomNames` / `roomSites` arrays each time. Re-rendering the whole
 * 3D tree for that stalls the JS thread, which is what drives the orbit gesture,
 * and shows up as drag lag. Only re-render when something the scene can actually
 * display has changed (voltage / power / battery are compared at the precision shown).
 */
function scenePropsEqual(prev: SceneProps, next: SceneProps) {
  return (
    prev.mode === next.mode &&
    prev.isActive === next.isActive &&
    prev.deviceStatus === next.deviceStatus &&
    prev.visualizationOnly === next.visualizationOnly &&
    prev.installedTileCount === next.installedTileCount &&
    sameTilePlacements(prev.tilePlacements, next.tilePlacements) &&
    prev.tileGridDimensions?.columns === next.tileGridDimensions?.columns &&
    prev.tileGridDimensions?.rows === next.tileGridDimensions?.rows &&
    sameList(prev.offlineTileIndexes, next.offlineTileIndexes) &&
    prev.footsteps === next.footsteps &&
    prev.activeTile === next.activeTile &&
    prev.powerMode === next.powerMode &&
    prev.roomSwitchDisabled === next.roomSwitchDisabled &&
    prev.holiday === next.holiday &&
    sameCallouts(prev.callouts, next.callouts) &&
    roundOrNull(prev.batteryPct) === roundOrNull(next.batteryPct) &&
    roundOrNull(prev.gridVoltage) === roundOrNull(next.gridVoltage) &&
    roundOrNull(prev.gridPower) === roundOrNull(next.gridPower) &&
    sameList(prev.bulbs, next.bulbs) &&
    sameList(prev.roomNames, next.roomNames) &&
    sameList(prev.roomSites, next.roomSites)
  );
}

export const TileHeatScene = React.memo(SvgTileHeatScene, scenePropsEqual);