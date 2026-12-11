import Svg, { Circle, G, Polygon, Text as SvgText } from "react-native-svg";
import { View, StyleSheet } from "react-native";
import { AppText as Text } from "./app-text";
import { scale } from "./glass-ui";
import {
  MAX_TILE_PLACEMENTS,
  normalizeTilePlacements,
  TILE_LAYOUT_GRID_SIZE,
  type TilePlacement,
} from "../lib/device-setup";
import { useTheme } from "../theme";

const TILE_COLORS = ["#7C2D12", "#9A3412", "#C2410C", "#EA580C", "#F97316"];

export type HeatmapTileDatum = {
  id: number;
  label: string;
  traffic: number;
  healthStatus?: "healthy" | "degraded" | "offline" | "unknown";
};

type Props = {
  tiles: readonly HeatmapTileDatum[];
  totalCount?: number;
  maxVisibleTiles?: number;
  compact?: boolean;
  showTraffic?: boolean;
  viewMode?: "view" | "diagnostic";
  activeThreshold?: number;
  tilePlacements?: TilePlacement[];
  selectedTileId?: number | null;
  onSelectTile?: (id: number) => void;
  emptyLabel?: string;
};

export function getHeatmapTileColor(traffic: number): string {
  const value = Math.min(1, Math.max(0, traffic));
  return TILE_COLORS[Math.floor(value * (TILE_COLORS.length - 1))];
}

function trianglePoints(col: number, row: number, half: 0 | 1) {
  const cellSize = 100;
  const x = col * cellSize;
  const y = row * cellSize;
  return half === 0
    ? `${x},${y} ${x + cellSize},${y} ${x},${y + cellSize}`
    : `${x + cellSize},${y} ${x + cellSize},${y + cellSize} ${x},${y + cellSize}`;
}

function triangleCenter(col: number, row: number, half: 0 | 1) {
  const cellSize = 100;
  return half === 0
    ? { x: col * cellSize + cellSize / 3, y: row * cellSize + cellSize / 3 }
    : {
        x: col * cellSize + (cellSize * 2) / 3,
        y: row * cellSize + (cellSize * 2) / 3,
      };
}

export function HeatmapTileGrid({
  tiles,
  totalCount,
  maxVisibleTiles = 60,
  showTraffic = true,
  viewMode = "view",
  activeThreshold = 0.75,
  tilePlacements,
  selectedTileId = null,
  onSelectTile,
  emptyLabel = "No tiles configured.",
}: Props) {
  const { colors: c } = useTheme();
  const visibleTiles = tiles.slice(
    0,
    Math.min(maxVisibleTiles, MAX_TILE_PLACEMENTS),
  );
  const placements = normalizeTilePlacements(
    tilePlacements,
    visibleTiles.length,
  );
  const configuredCount = totalCount ?? tiles.length;
  const cellSize = 100;
  const sceneSize = TILE_LAYOUT_GRID_SIZE * cellSize;

  if (configuredCount === 0) {
    return <Text style={[styles.empty, { color: c.muted }]}>{emptyLabel}</Text>;
  }

  const occupiedSlots = new Set(
    placements.map((placement) => `${placement.col}:${placement.row}:${placement.half}`),
  );

  return (
    <View style={styles.container}>
      <View style={styles.canvas}>
        <Svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${sceneSize} ${sceneSize}`}
          preserveAspectRatio="xMidYMid meet"
        >
          {Array.from(
            { length: TILE_LAYOUT_GRID_SIZE * TILE_LAYOUT_GRID_SIZE * 2 },
            (_, index) => {
              const cell = Math.floor(index / 2);
              const col = cell % TILE_LAYOUT_GRID_SIZE;
              const row = Math.floor(cell / TILE_LAYOUT_GRID_SIZE);
              const half = (index % 2) as 0 | 1;
              const occupied = occupiedSlots.has(`${col}:${row}:${half}`);
              return (
                <Polygon
                  key={`slot-${col}-${row}-${half}`}
                  points={trianglePoints(col, row, half)}
                  fill={occupied ? "transparent" : c.surfaceMuted}
                  fillOpacity={occupied ? 0 : 0.25}
                  stroke={c.line}
                  strokeWidth={1}
                />
              );
            },
          )}
          {visibleTiles.map((tile, index) => {
            const placement = placements[index];
            const center = triangleCenter(
              placement.col,
              placement.row,
              placement.half,
            );
            const flagged =
              viewMode === "diagnostic" && tile.traffic >= activeThreshold;
            const selected = tile.id === selectedTileId;
            const fill =
              tile.healthStatus === "offline"
                ? "#EF4444"
                : flagged
                  ? "#F97316"
                  : getHeatmapTileColor(tile.traffic);
            const healthColor =
              tile.healthStatus === "offline"
                ? "#EF4444"
                : tile.healthStatus === "degraded"
                  ? "#F59E0B"
                  : tile.healthStatus === "healthy"
                    ? "#22C55E"
                    : "#94A3B8";

            return (
              <G
                key={tile.id}
                onPress={onSelectTile ? () => onSelectTile(tile.id) : undefined}
              >
                <Polygon
                  points={trianglePoints(
                    placement.col,
                    placement.row,
                    placement.half,
                  )}
                  fill={fill}
                  stroke={selected ? "#FDBA74" : "rgba(255,255,255,0.8)"}
                  strokeWidth={selected ? 4 : 2}
                />
                <SvgText
                  x={center.x}
                  y={center.y - 2}
                  fill="#FFFFFF"
                  fontSize={12}
                  fontWeight="800"
                  textAnchor="middle"
                >
                  {tile.label.toUpperCase().slice(0, 5)}
                </SvgText>
                {showTraffic ? (
                  <SvgText
                    x={center.x}
                    y={center.y + 13}
                    fill="#FFFFFF"
                    fontSize={10}
                    fontWeight="700"
                    textAnchor="middle"
                  >
                    {`${Math.round(tile.traffic * 100)}%`}
                  </SvgText>
                ) : null}
                {tile.healthStatus ? (
                  <Circle
                    cx={center.x + 21}
                    cy={center.y - 19}
                    r={5}
                    fill={healthColor}
                    stroke="#FFFFFF"
                    strokeWidth={1}
                  />
                ) : null}
              </G>
            );
          })}
        </Svg>
      </View>
      {configuredCount > visibleTiles.length ? (
        <Text style={[styles.more, { color: c.muted }]}>
          Showing {visibleTiles.length} of {configuredCount} tiles
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: "100%", gap: scale(6) },
  canvas: { width: "100%", aspectRatio: 1 },
  empty: {
    fontSize: scale(10),
    textAlign: "center",
    paddingVertical: scale(14),
  },
  more: { fontSize: scale(8), textAlign: "center", marginTop: scale(2) },
});
