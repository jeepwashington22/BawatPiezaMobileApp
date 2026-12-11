import { useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import Svg, { G, Polygon, Text as SvgText } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";

import { AppText as Text } from "./app-text";
import { scale } from "./glass-ui";
import {
  compactTileLayout,
  createDefaultTileGridDimensions,
  normalizeTileGridDimensions,
  TILE_LAYOUT_GRID_SIZE,
  type TileGridDimensions,
  type TilePlacement,
} from "../lib/device-setup";
import { fonts, useTheme } from "../theme";

const CELL_SIZE = 64;
const GRID_MARGIN = 20;

type GridWindow = {
  startCol: number;
  startRow: number;
  cols: number;
  rows: number;
  maxCols: number;
  maxRows: number;
  width: number;
  height: number;
};

type Props = {
  tileCount: number;
  placements: TilePlacement[];
  dimensions: TileGridDimensions;
  onChange: (placements: TilePlacement[]) => void;
  onDimensionsChange: (dimensions: TileGridDimensions) => void;
  disabled?: boolean;
};

function samePlacement(first: TilePlacement, second: TilePlacement) {
  return (
    first.col === second.col &&
    first.row === second.row &&
    first.half === second.half
  );
}

function createGridWindow(
  dimensions: TileGridDimensions,
  placements: TilePlacement[],
): GridWindow {
  const minCol = placements.length
    ? Math.min(...placements.map((placement) => placement.col))
    : 0;
  const maxCol = placements.length
    ? Math.max(...placements.map((placement) => placement.col))
    : 0;
  const minRow = placements.length
    ? Math.min(...placements.map((placement) => placement.row))
    : 0;
  const maxRow = placements.length
    ? Math.max(...placements.map((placement) => placement.row))
    : 0;
  const occupiedCols = maxCol - minCol + 1;
  const occupiedRows = maxRow - minRow + 1;
  const cols = Math.min(
    TILE_LAYOUT_GRID_SIZE,
    Math.max(dimensions.columns, occupiedCols),
  );
  const rows = Math.min(
    TILE_LAYOUT_GRID_SIZE,
    Math.max(dimensions.rows, occupiedRows),
  );
  const startCol = Math.max(0, minCol - (cols - occupiedCols));
  const startRow = Math.max(0, minRow - (rows - occupiedRows));

  return {
    startCol,
    startRow,
    cols,
    rows,
    maxCols: TILE_LAYOUT_GRID_SIZE,
    maxRows: TILE_LAYOUT_GRID_SIZE,
    width: cols * CELL_SIZE + GRID_MARGIN * 2,
    height: rows * CELL_SIZE + GRID_MARGIN * 2,
  };
}

function slotAtPoint(
  x: number,
  y: number,
  canvasWidth: number,
  grid: GridWindow,
): TilePlacement | null {
  if (!canvasWidth) return null;
  const scaleFactor = grid.width / canvasWidth;
  const gridX = x * scaleFactor - GRID_MARGIN;
  const gridY = y * scaleFactor - GRID_MARGIN;
  if (
    gridX < 0 ||
    gridY < 0 ||
    gridX >= grid.cols * CELL_SIZE ||
    gridY >= grid.rows * CELL_SIZE
  ) {
    return null;
  }

  const col = Math.floor(gridX / CELL_SIZE);
  const row = Math.floor(gridY / CELL_SIZE);
  const localX = (gridX % CELL_SIZE) / CELL_SIZE;
  const localY = (gridY % CELL_SIZE) / CELL_SIZE;
  return {
    col: grid.startCol + col,
    row: grid.startRow + row,
    half: localX + localY <= 1 ? 0 : 1,
  };
}

function occupiedSpan(placements: TilePlacement[], axis: "columns" | "rows") {
  if (!placements.length) return 1;
  const coordinates = placements.map((placement) =>
    axis === "columns" ? placement.col : placement.row,
  );
  return Math.max(...coordinates) - Math.min(...coordinates) + 1;
}

function trianglePoints(x: number, y: number, half: 0 | 1) {
  return half === 0
    ? `${x},${y} ${x + CELL_SIZE},${y} ${x},${y + CELL_SIZE}`
    : `${x + CELL_SIZE},${y} ${x + CELL_SIZE},${y + CELL_SIZE} ${x},${y + CELL_SIZE}`;
}

function triangleCenter(x: number, y: number, half: 0 | 1) {
  return half === 0
    ? { x: x + CELL_SIZE / 3, y: y + CELL_SIZE / 3 + 3 }
    : { x: x + (CELL_SIZE * 2) / 3, y: y + (CELL_SIZE * 2) / 3 + 3 };
}

export function TriangularTileLayoutEditor({
  tileCount,
  placements,
  dimensions,
  onChange,
  onDimensionsChange,
  disabled = false,
}: Props) {
  const { colors: c } = useTheme();
  const [baseDimensions] = useState(() =>
    createDefaultTileGridDimensions(tileCount, placements),
  );
  const [grid, setGrid] = useState(() =>
    createGridWindow(
      normalizeTileGridDimensions(dimensions, tileCount, placements),
      placements,
    ),
  );
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [previewPlacements, setPreviewPlacements] = useState(placements);
  const [draggingTile, setDraggingTile] = useState<number | null>(null);
  const [selectedTile, setSelectedTile] = useState<number | null>(null);
  const [targetSlot, setTargetSlot] = useState<TilePlacement | null>(null);
  const canvasWidthRef = useRef(0);
  const previewRef = useRef(placements);
  const initialPlacementsRef = useRef(placements);
  const dragIndexRef = useRef<number | null>(null);
  const selectedTileRef = useRef<number | null>(null);

  const addGridSpace = (axis: "columns" | "rows") => {
    if (disabled) return;
    const currentCount = axis === "columns" ? grid.cols : grid.rows;
    const maxCount = axis === "columns" ? grid.maxCols : grid.maxRows;
    if (currentCount >= maxCount) return;

    const nextDimensions = {
      columns: axis === "columns" ? currentCount + 1 : grid.cols,
      rows: axis === "rows" ? currentCount + 1 : grid.rows,
    };
    const nextGrid = createGridWindow(nextDimensions, previewRef.current);
    setGrid(nextGrid);
    onDimensionsChange(nextDimensions);
  };

  const reducibleGridSpace = (axis: "columns" | "rows") => {
    const currentCount = axis === "columns" ? grid.cols : grid.rows;
    if (currentCount <= 1) return null;

    const start = axis === "columns" ? grid.startCol : grid.startRow;
    const end = start + currentCount - 1;
    const candidates = [
      start,
      end,
      ...Array.from(
        { length: Math.max(0, currentCount - 2) },
        (_, index) => start + index + 1,
      ),
    ];
    const nextDimensions = {
      columns: axis === "columns" ? grid.cols - 1 : grid.cols,
      rows: axis === "rows" ? grid.rows - 1 : grid.rows,
    };

    for (const space of candidates) {
      const hasTile = previewPlacements.some((placement) =>
        axis === "columns" ? placement.col === space : placement.row === space,
      );
      if (hasTile) continue;

      const nextPlacements = previewPlacements.map((placement) => {
        const coordinate =
          axis === "columns" ? placement.col : placement.row;
        if (coordinate < space) return placement;
        return axis === "columns"
          ? { ...placement, col: placement.col - 1 }
          : { ...placement, row: placement.row - 1 };
      });
      if (
        nextDimensions.columns * nextDimensions.rows * 2 <
          nextPlacements.length ||
        nextDimensions.columns < occupiedSpan(nextPlacements, "columns") ||
        nextDimensions.rows < occupiedSpan(nextPlacements, "rows")
      ) {
        continue;
      }
      return space;
    }

    return null;
  };

  const reduceGridSpace = (axis: "columns" | "rows") => {
    if (disabled) return;
    const space = reducibleGridSpace(axis);
    if (space === null) return;
    const nextDimensions = {
      columns: axis === "columns" ? grid.cols - 1 : grid.cols,
      rows: axis === "rows" ? grid.rows - 1 : grid.rows,
    };
    const nextPlacements = previewRef.current.map((placement) => {
      const coordinate =
        axis === "columns" ? placement.col : placement.row;
      if (coordinate < space) return placement;
      return axis === "columns"
        ? { ...placement, col: placement.col - 1 }
        : { ...placement, row: placement.row - 1 };
    });
    const nextGrid = createGridWindow(nextDimensions, nextPlacements);
    if (nextGrid.cols >= grid.cols && nextGrid.rows >= grid.rows) return;

    previewRef.current = nextPlacements;
    initialPlacementsRef.current = nextPlacements;
    setPreviewPlacements(nextPlacements);
    selectedTileRef.current = null;
    setSelectedTile(null);
    onChange(nextPlacements);
    setGrid(nextGrid);
    onDimensionsChange(nextDimensions);
  };

  const updatePreview = (event: GestureResponderEvent) => {
    const index = dragIndexRef.current;
    if (index === null) return;
    const { locationX, locationY } = event.nativeEvent;
    const nextSlot = slotAtPoint(
      locationX,
      locationY,
      canvasWidthRef.current,
      grid,
    );
    setTargetSlot(nextSlot);
    if (!nextSlot || samePlacement(previewRef.current[index], nextSlot)) return;

    const occupiedIndex = previewRef.current.findIndex(
      (placement, tileIndex) =>
        tileIndex !== index && samePlacement(placement, nextSlot),
    );
    const next =
      occupiedIndex < 0
        ? previewRef.current.map((placement, tileIndex) =>
            tileIndex === index ? nextSlot : placement,
          )
        : previewRef.current.map((placement, tileIndex) => {
            if (tileIndex === index) return previewRef.current[occupiedIndex];
            if (tileIndex === occupiedIndex) return previewRef.current[index];
            return placement;
          });
    previewRef.current = next;
    setPreviewPlacements(next);
  };

  const beginDrag = (event: GestureResponderEvent) => {
    const slot = slotAtPoint(
      event.nativeEvent.locationX,
      event.nativeEvent.locationY,
      canvasWidthRef.current,
      grid,
    );
    if (!slot) return;
    setTargetSlot(slot);
    const tileIndex = previewRef.current.findIndex((placement) =>
      samePlacement(placement, slot),
    );
    const index = selectedTileRef.current ?? tileIndex;
    if (index < 0) return;
    dragIndexRef.current = index;
    if (selectedTileRef.current === null) {
      selectedTileRef.current = index;
      setSelectedTile(index);
    }
    setDraggingTile(index);
  };

  const endDrag = (event: GestureResponderEvent) => {
    updatePreview(event);
    const next = previewRef.current;
    if (
      next.some(
        (placement, index) =>
          !samePlacement(placement, initialPlacementsRef.current[index]),
      )
    ) {
      const compactedLayout = compactTileLayout(next, tileCount);
      const compactedGrid = createGridWindow(
        compactedLayout.dimensions,
        compactedLayout.placements,
      );
      previewRef.current = compactedLayout.placements;
      setPreviewPlacements(compactedLayout.placements);
      setGrid(compactedGrid);
      onChange(compactedLayout.placements);
      onDimensionsChange(compactedLayout.dimensions);
      initialPlacementsRef.current = compactedLayout.placements;
      selectedTileRef.current = null;
      setSelectedTile(null);
    }
    dragIndexRef.current = null;
    setDraggingTile(null);
    setTargetSlot(null);
  };

  const cancelDrag = () => {
    previewRef.current = initialPlacementsRef.current;
    setPreviewPlacements(initialPlacementsRef.current);
    dragIndexRef.current = null;
    selectedTileRef.current = null;
    setSelectedTile(null);
    setDraggingTile(null);
    setTargetSlot(null);
  };

  const updateCanvasWidth = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    canvasWidthRef.current = width;
    setCanvasWidth(width);
  };

  return (
    <View style={styles.container}>
      <Text style={[styles.instruction, { color: c.muted }]}>
        Drag a tile or tap one to show open spots, then tap a spot to move it.
        Tap another tile to swap. Empty rows and columns compact on load, after
        moving tiles, and before saving. Use + or − to adjust spaces while
        arranging.
      </Text>
      <View style={styles.dimensionControls}>
        {(["columns", "rows"] as const).map((axis) => {
          const currentCount = axis === "columns" ? grid.cols : grid.rows;
          const maxCount =
            axis === "columns" ? grid.maxCols : grid.maxRows;
          const canReduce = reducibleGridSpace(axis) !== null;
          const label = axis === "columns" ? "Columns" : "Rows";
          return (
            <View
              key={axis}
              style={[
                styles.dimensionControl,
                { backgroundColor: c.surfaceMuted, borderColor: c.line },
              ]}
            >
              <Text style={[styles.dimensionLabel, { color: c.text }]}>
                {label}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Reduce ${label.toLowerCase()}`}
                accessibilityState={{ disabled: !canReduce || disabled }}
                disabled={!canReduce || disabled}
                onPress={() => reduceGridSpace(axis)}
                style={({ pressed }) => [
                  styles.dimensionButton,
                  { opacity: !canReduce || disabled ? 0.4 : pressed ? 0.65 : 1 },
                ]}
              >
                <Ionicons
                  name="remove-circle-outline"
                  size={scale(16)}
                  color={c.accent}
                />
              </Pressable>
              <Text style={[styles.dimensionValue, { color: c.muted }]}>
                {currentCount}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Add ${label.toLowerCase()}`}
                accessibilityState={{
                  disabled: currentCount >= maxCount || disabled,
                }}
                disabled={currentCount >= maxCount || disabled}
                onPress={() => addGridSpace(axis)}
                style={({ pressed }) => [
                  styles.dimensionButton,
                  {
                    opacity:
                      currentCount >= maxCount || disabled
                        ? 0.4
                        : pressed
                          ? 0.65
                          : 1,
                  },
                ]}
              >
                <Ionicons
                  name="add-circle-outline"
                  size={scale(16)}
                  color={c.accent}
                />
              </Pressable>
            </View>
          );
        })}
      </View>
      {(grid.cols > baseDimensions.columns &&
        !reducibleGridSpace("columns")) ||
      (grid.rows > baseDimensions.rows &&
        !reducibleGridSpace("rows")) ? (
        <Text style={[styles.instruction, { color: c.muted }]}>
          A row or column can only be removed when it has no tiles and the
          remaining grid can fit every tile.
        </Text>
      ) : null}
      <View
        style={[styles.canvas, { aspectRatio: grid.width / grid.height }]}
        onLayout={updateCanvasWidth}
        onStartShouldSetResponder={(event) => {
          if (disabled) return false;
          const slot = slotAtPoint(
            event.nativeEvent.locationX,
            event.nativeEvent.locationY,
            canvasWidthRef.current,
            grid,
          );
          if (!slot) return false;
          return (
            selectedTileRef.current !== null ||
            previewRef.current.some((placement) => samePlacement(placement, slot))
          );
        }}
        onMoveShouldSetResponder={() => dragIndexRef.current !== null}
        onResponderGrant={beginDrag}
        onResponderMove={updatePreview}
        onResponderRelease={endDrag}
        onResponderTerminate={cancelDrag}
        onResponderTerminationRequest={() => false}
        accessibilityLabel={`Triangular tile layout editor with ${tileCount} tiles`}
      >
        {canvasWidth > 0 ? (
          <Svg
            width="100%"
            height="100%"
            viewBox={`0 0 ${grid.width} ${grid.height}`}
            pointerEvents="none"
          >
            {selectedTile !== null ||
            draggingTile !== null ||
            grid.cols > baseDimensions.columns ||
            grid.rows > baseDimensions.rows
              ? Array.from(
                  { length: grid.cols * grid.rows * 2 },
                  (_, index) => {
                    const box = Math.floor(index / 2);
                    const col = box % grid.cols;
                    const row = Math.floor(box / grid.cols);
                    const half = (index % 2) as 0 | 1;
                    return (
                      <Polygon
                        key={`drop-slot-${col}-${row}-${half}`}
                        points={trianglePoints(
                          GRID_MARGIN + col * CELL_SIZE,
                          GRID_MARGIN + row * CELL_SIZE,
                          half,
                        )}
                        fill="transparent"
                        stroke={c.line}
                        strokeOpacity={0.55}
                        strokeWidth={0.8}
                      />
                    );
                  },
                )
              : null}
            {previewPlacements.map((placement, index) => {
              const x =
                GRID_MARGIN + (placement.col - grid.startCol) * CELL_SIZE;
              const y =
                GRID_MARGIN + (placement.row - grid.startRow) * CELL_SIZE;
              const center = triangleCenter(x, y, placement.half);
              const selected =
                selectedTile === index || draggingTile === index;
              return (
                <G key={`tile-${index}`}>
                  <Polygon
                    points={trianglePoints(x, y, placement.half)}
                    fill={c.accent}
                    fillOpacity={0.95}
                    stroke={selected ? "#FDBA74" : c.text}
                    strokeWidth={selected ? 3 : 1.5}
                  />
                  <SvgText
                    x={center.x}
                    y={center.y}
                    fill={c.text}
                    fontSize={10}
                    fontWeight="800"
                    textAnchor="middle"
                  >
                    {`T${index + 1}`}
                  </SvgText>
                </G>
              );
            })}
            {targetSlot ? (
              <Polygon
                points={trianglePoints(
                  GRID_MARGIN + (targetSlot.col - grid.startCol) * CELL_SIZE,
                  GRID_MARGIN + (targetSlot.row - grid.startRow) * CELL_SIZE,
                  targetSlot.half,
                )}
                fill="transparent"
                stroke="#FDBA74"
                strokeWidth={3}
              />
            ) : null}
          </Svg>
        ) : null}
      </View>
      <Text style={[styles.count, { color: c.muted }]}>
        {tileCount} triangular {tileCount === 1 ? "tile" : "tiles"} · Heatmap
        layout · {grid.cols} columns × {grid.rows} rows
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: "100%", gap: scale(8) },
  dimensionControls: { flexDirection: "row", gap: scale(8) },
  dimensionControl: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderRadius: scale(10),
    paddingHorizontal: scale(8),
    paddingVertical: scale(4),
  },
  dimensionLabel: { fontSize: scale(8), fontFamily: fonts.semibold },
  dimensionValue: { fontSize: scale(8), fontFamily: fonts.semibold },
  dimensionButton: { padding: scale(1) },
  instruction: {
    fontSize: scale(9),
    fontFamily: fonts.medium,
    lineHeight: scale(14),
  },
  canvas: { width: "100%", overflow: "hidden" },
  count: { fontSize: scale(8), fontFamily: fonts.semibold, textAlign: "right" },
});
