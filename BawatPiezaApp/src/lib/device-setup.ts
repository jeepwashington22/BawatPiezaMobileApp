import AsyncStorage from "@react-native-async-storage/async-storage";

export type TilePlacement = {
  col: number;
  row: number;
  half: 0 | 1;
};

export type TileGridDimensions = {
  columns: number;
  rows: number;
};

export const TILE_LAYOUT_GRID_SIZE = 5;
export const MAX_TILE_PLACEMENTS =
  TILE_LAYOUT_GRID_SIZE * TILE_LAYOUT_GRID_SIZE * 2;

function normalizedTileCount(tileCount: number) {
  return Number.isFinite(tileCount)
    ? Math.max(0, Math.min(MAX_TILE_PLACEMENTS, Math.floor(tileCount)))
    : 0;
}

export function createDefaultTilePlacements(tileCount: number): TilePlacement[] {
  const count = normalizedTileCount(tileCount);
  const boxes = Math.ceil(count / 2);
  const cols = Math.max(
    1,
    Math.min(TILE_LAYOUT_GRID_SIZE, Math.ceil(Math.sqrt(boxes))),
  );

  return Array.from({ length: count }, (_, index) => {
    const box = Math.floor(index / 2);
    return {
      col: box % cols,
      row: Math.floor(box / cols),
      half: (index % 2) as 0 | 1,
    };
  });
}

export function normalizeTilePlacements(
  value: unknown,
  tileCount: number,
): TilePlacement[] {
  const count = normalizedTileCount(tileCount);
  if (!Array.isArray(value) || value.length !== count) {
    return createDefaultTilePlacements(count);
  }

  const placements: TilePlacement[] = [];
  const occupiedSlots = new Set<string>();
  for (const item of value) {
    if (
      typeof item !== "object" ||
      item === null ||
      !("col" in item) ||
      !("row" in item) ||
      !("half" in item) ||
      typeof item.col !== "number" ||
      typeof item.row !== "number" ||
      !Number.isSafeInteger(item.col) ||
      !Number.isSafeInteger(item.row) ||
      item.col < 0 ||
      item.col >= TILE_LAYOUT_GRID_SIZE ||
      item.row < 0 ||
      item.row >= TILE_LAYOUT_GRID_SIZE ||
      (item.half !== 0 && item.half !== 1)
    ) {
      return createDefaultTilePlacements(count);
    }

    const slot = `${item.col}:${item.row}:${item.half}`;
    if (occupiedSlots.has(slot)) return createDefaultTilePlacements(count);
    occupiedSlots.add(slot);
    placements.push({
      col: item.col,
      row: item.row,
      half: item.half,
    });
  }

  return placements;
}

export function createDefaultTileGridDimensions(
  tileCount: number,
  placements: TilePlacement[],
): TileGridDimensions {
  const count = normalizedTileCount(tileCount);
  const boxes = Math.max(1, Math.ceil((count + 1) / 2));
  const columns = Math.max(
    1,
    Math.min(TILE_LAYOUT_GRID_SIZE, Math.ceil(Math.sqrt(boxes))),
  );
  const rows = Math.ceil(boxes / columns);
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

  return {
    columns: Math.min(TILE_LAYOUT_GRID_SIZE, Math.max(columns, maxCol - minCol + 1)),
    rows: Math.min(TILE_LAYOUT_GRID_SIZE, Math.max(rows, maxRow - minRow + 1)),
  };
}

export function normalizeTileGridDimensions(
  value: unknown,
  tileCount: number,
  placements: TilePlacement[],
): TileGridDimensions {
  const fallback = createDefaultTileGridDimensions(tileCount, placements);
  if (
    typeof value !== "object" ||
    value === null ||
    !("columns" in value) ||
    !("rows" in value) ||
    typeof value.columns !== "number" ||
    typeof value.rows !== "number" ||
    !Number.isSafeInteger(value.columns) ||
    !Number.isSafeInteger(value.rows)
  ) {
    return fallback;
  }

  const columns = Math.max(
    1,
    Math.min(TILE_LAYOUT_GRID_SIZE, value.columns),
  );
  const rows = Math.max(1, Math.min(TILE_LAYOUT_GRID_SIZE, value.rows));
  const occupiedColumns = placements.length
    ? Math.max(...placements.map((placement) => placement.col)) -
      Math.min(...placements.map((placement) => placement.col)) +
      1
    : 1;
  const occupiedRows = placements.length
    ? Math.max(...placements.map((placement) => placement.row)) -
      Math.min(...placements.map((placement) => placement.row)) +
      1
    : 1;

  if (
    columns * rows * 2 < normalizedTileCount(tileCount) ||
    columns < occupiedColumns ||
    rows < occupiedRows
  ) {
    return fallback;
  }

  return { columns, rows };
}

export function compactTileLayout(
  placementsValue: unknown,
  tileCount: number,
): {
  placements: TilePlacement[];
  dimensions: TileGridDimensions;
} {
  const placements = normalizeTilePlacements(placementsValue, tileCount);
  const columns = [...new Set(placements.map((placement) => placement.col))].sort(
    (first, second) => first - second,
  );
  const rows = [...new Set(placements.map((placement) => placement.row))].sort(
    (first, second) => first - second,
  );
  const columnIndexes = new Map(columns.map((column, index) => [column, index]));
  const rowIndexes = new Map(rows.map((row, index) => [row, index]));

  return {
    placements: placements.map((placement) => ({
      ...placement,
      col: columnIndexes.get(placement.col) ?? 0,
      row: rowIndexes.get(placement.row) ?? 0,
    })),
    dimensions: {
      columns: Math.max(1, columns.length),
      rows: Math.max(1, rows.length),
    },
  };
}

export function toDeploymentSlug(location: string): string {
  return location
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9()_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

export function deviceSetupRequiredKey(userId: string): string {
  return `bawatpieza_device_setup_required:${userId}`;
}

export async function isDeviceSetupPending(
  userId: string | null | undefined,
): Promise<boolean> {
  if (!userId) return false;
  return (
    (await AsyncStorage.getItem(deviceSetupRequiredKey(userId))) === "1"
  );
}

export function installedTileCountKey(hubId: string): string {
  return `bawatpieza_installed_tile_count:${hubId}`;
}
