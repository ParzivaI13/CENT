import {
  CargoPreset,
  OccupiedBox,
  PackingInputItem,
  PlacedPallet,
  TrailerDimensions,
} from '../models/cargo.models';

export const COLLISION_SKIN = 0.02;

const FLOAT_EPS = 1e-6;
const SUPPORT_Y_TOLERANCE = 0.015;
const MIN_SUPPORT_RATIO = 0.45;
const COMPACT_STEP = 0.05;

export type PreferredOrientation = 'asIs' | 'rotated' | 'forceAsIs' | 'forceRotated';

export interface BoxBounds {
  x: number;
  y: number;
  z: number;
  w: number;
  l: number;
  h: number;
}

export interface SpotResult {
  x: number;
  y: number;
  z: number;
  rotated: boolean;
}

function compareDesc(a: number, b: number): number {
  if (Math.abs(b - a) > FLOAT_EPS) {
    return b - a;
  }
  return 0;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Deterministic canonical comparator so input order never changes packing output. */
export function comparePalletsCanonical(a: CargoPreset, b: CargoPreset): number {
  const volDiff = compareDesc(a.width * a.length * a.height, b.width * b.length * b.height);
  if (volDiff !== 0) return volDiff;

  const areaDiff = compareDesc(a.width * a.length, b.width * b.length);
  if (areaDiff !== 0) return areaDiff;

  const maxDimDiff = compareDesc(Math.max(a.width, a.length), Math.max(b.width, b.length));
  if (maxDimDiff !== 0) return maxDimDiff;

  const minDimDiff = compareDesc(Math.min(a.width, a.length), Math.min(b.width, b.length));
  if (minDimDiff !== 0) return minDimDiff;

  const lenDiff = compareDesc(a.length, b.length);
  if (lenDiff !== 0) return lenDiff;

  const widthDiff = compareDesc(a.width, b.width);
  if (widthDiff !== 0) return widthDiff;

  const heightDiff = compareDesc(a.height, b.height);
  if (heightDiff !== 0) return heightDiff;

  if (a.stackable !== b.stackable) {
    return a.stackable ? -1 : 1;
  }

  const nameDiff = compareStrings(a.name, b.name);
  if (nameDiff !== 0) return nameDiff;

  return compareStrings(a.id, b.id);
}

/** Canonical grouping key based on pallet dimensions and stackability. */
export function palletDimensionKey(preset: CargoPreset): string {
  return `${preset.length.toFixed(4)}_${preset.width.toFixed(4)}_${preset.height.toFixed(4)}_${preset.stackable ? 1 : 0}`;
}

/** Expand grouped input items into a flat list of cloned CargoPreset entries. */
export function expandPackingItems(items: PackingInputItem[]): CargoPreset[] {
  const expanded: CargoPreset[] = [];
  for (const item of items) {
    const qty = Math.max(0, Math.floor(item.quantity));
    for (let i = 0; i < qty; i++) {
      expanded.push({ ...item.preset });
    }
  }
  return expanded;
}

/** Return a new array of pallets sorted by the strict deterministic tie-breaker chain. */
export function canonicalSortPallets(pallets: CargoPreset[]): CargoPreset[] {
  return [...pallets].sort(comparePalletsCanonical);
}

/** Check axis-aligned bounding box overlap with a collision skin tolerance. */
export function aabbOverlaps(a: BoxBounds, b: BoxBounds, skin = COLLISION_SKIN): boolean {
  const xOv = Math.abs(a.x - b.x) < (a.w / 2 + b.w / 2 - skin);
  const zOv = Math.abs(a.z - b.z) < (a.l / 2 + b.l / 2 - skin);
  const yOv = Math.abs(a.y - b.y) < (a.h / 2 + b.h / 2 - skin);
  return xOv && zOv && yOv;
}

/** Verify a box lies completely inside trailer bounds. */
export function isWithinTrailer(box: BoxBounds, trailer: TrailerDimensions): boolean {
  const halfW = trailer.width / 2;
  const halfL = trailer.length / 2;
  return (
    box.x - box.w / 2 >= -halfW - FLOAT_EPS &&
    box.x + box.w / 2 <= halfW + FLOAT_EPS &&
    box.z - box.l / 2 >= -halfL - FLOAT_EPS &&
    box.z + box.l / 2 <= halfL + FLOAT_EPS &&
    box.y - box.h / 2 >= -FLOAT_EPS &&
    box.y + box.h / 2 <= trailer.height + FLOAT_EPS
  );
}

/** Compute total supporting contact area directly underneath a candidate box. */
export function computeSupportArea(
  candidate: BoxBounds,
  occupied: readonly OccupiedBox[],
  skin = COLLISION_SKIN
): number {
  const bottomY = candidate.y - candidate.h / 2;
  let supportArea = 0;

  for (const occ of occupied) {
    if (!occ.stackable) continue;
    if (Math.abs((occ.y + occ.h / 2) - bottomY) > SUPPORT_Y_TOLERANCE) continue;

    const ox =
      Math.min(candidate.x + candidate.w / 2, occ.x + occ.w / 2) -
      Math.max(candidate.x - candidate.w / 2, occ.x - occ.w / 2);
    const oz =
      Math.min(candidate.z + candidate.l / 2, occ.z + occ.l / 2) -
      Math.max(candidate.z - candidate.l / 2, occ.z - occ.l / 2);

    if (ox > skin && oz > skin) {
      supportArea += ox * oz;
    }
  }

  return supportArea;
}

/** Compute used trailer length from back wall (-trailerLength/2) to frontmost cargo edge. */
export function computeUsedLength(
  placed: readonly Pick<PlacedPallet, 'z' | 'l'>[],
  trailerLength: number
): number {
  if (placed.length === 0) return 0;
  const halfL = trailerLength / 2;
  let maxZ = -halfL;
  for (const p of placed) {
    const end = p.z + p.l / 2;
    if (end > maxZ) maxZ = end;
  }
  return Math.min(trailerLength, Math.max(0, maxZ + halfL));
}

function comparePlacedForCompaction(a: PlacedPallet, b: PlacedPallet): number {
  if (Math.abs(a.z - b.z) > FLOAT_EPS) return a.z - b.z;
  if (Math.abs(a.y - b.y) > FLOAT_EPS) return a.y - b.y;
  if (Math.abs(a.x - b.x) > FLOAT_EPS) return a.x - b.x;
  const wDiff = compareDesc(a.w, b.w);
  if (wDiff !== 0) return wDiff;
  const lDiff = compareDesc(a.l, b.l);
  if (lDiff !== 0) return lDiff;
  const hDiff = compareDesc(a.h, b.h);
  if (hDiff !== 0) return hDiff;
  return comparePalletsCanonical(a.preset, b.preset);
}

/** Deterministically compact placed pallets toward the back wall (-trailer.length / 2). */
export function compactOccupiedZ(
  placed: PlacedPallet[],
  trailer: TrailerDimensions,
  allowStacking: boolean
): void {
  if (placed.length <= 1) return;

  const halfL = trailer.length / 2;
  placed.sort(comparePlacedForCompaction);

  for (let i = 0; i < placed.length; i++) {
    const item = placed[i];
    const minPossibleZ = -halfL + item.l / 2;
    let bestZ = item.z;

    const canOccupy = (candidateZ: number): boolean => {
      const candidate: BoxBounds = {
        x: item.x,
        y: item.y,
        z: candidateZ,
        w: item.w,
        l: item.l,
        h: item.h,
      };
      if (candidateZ < minPossibleZ - FLOAT_EPS) return false;

      for (let j = 0; j < placed.length; j++) {
        if (i === j) continue;
        if (aabbOverlaps(candidate, placed[j], COLLISION_SKIN)) {
          return false;
        }
      }

      if (allowStacking) {
        const bottomY = item.y - item.h / 2;
        if (bottomY > FLOAT_EPS) {
          const area = item.w * item.l;
          const others: OccupiedBox[] = [];
          for (let j = 0; j < placed.length; j++) {
            if (i !== j) others.push(placed[j]);
          }
          if (computeSupportArea(candidate, others, COLLISION_SKIN) < area * MIN_SUPPORT_RATIO) {
            return false;
          }
        }
      }

      return true;
    };

    while (bestZ - COMPACT_STEP >= minPossibleZ - FLOAT_EPS) {
      const nextZ = Math.max(minPossibleZ, bestZ - COMPACT_STEP);
      if (!canOccupy(nextZ)) break;
      bestZ = nextZ;
    }

    // Fine-snap flush against back wall or nearest blocking obstacle behind this pallet
    let snapTargetZ = minPossibleZ;
    for (let j = 0; j < placed.length; j++) {
      if (i === j) continue;
      const other = placed[j];
      const xOv = Math.abs(item.x - other.x) < (item.w / 2 + other.w / 2 - COLLISION_SKIN);
      const yOv = Math.abs(item.y - other.y) < (item.h / 2 + other.h / 2 - COLLISION_SKIN);
      if (xOv && yOv) {
        const otherFrontZ = other.z + other.l / 2 + item.l / 2;
        if (otherFrontZ <= bestZ + FLOAT_EPS && otherFrontZ > snapTargetZ) {
          snapTargetZ = otherFrontZ;
        }
      }
    }

    if (snapTargetZ < bestZ - FLOAT_EPS && canOccupy(snapTargetZ)) {
      bestZ = snapTargetZ;
    }

    item.z = Math.max(minPossibleZ, bestZ);
  }

  placed.sort(comparePlacedForCompaction);
}

/**
 * Find an optimal, collision-free, supported anchor-point placement for a single pallet.
 * When allowStacking is false, only floor placements (y = preset.height / 2) are considered.
 */
export function findSingleSpotGeometry(
  trailer: TrailerDimensions,
  preset: CargoPreset,
  occupied: readonly OccupiedBox[],
  allowStacking: boolean,
  preferredOrient?: PreferredOrientation
): SpotResult | null {
  const halfW = trailer.width / 2;
  const halfL = trailer.length / 2;
  const currentMaxZ = occupied.length > 0
    ? occupied.reduce((max, occ) => Math.max(max, occ.z + occ.l / 2), -halfL)
    : -halfL;

  let orientations: { w: number; l: number; rotated: boolean }[] = [
    { w: preset.width, l: preset.length, rotated: false },
    { w: preset.length, l: preset.width, rotated: true },
  ];

  if (preferredOrient === 'forceAsIs') {
    orientations = [{ w: preset.width, l: preset.length, rotated: false }];
  } else if (preferredOrient === 'forceRotated') {
    orientations = [{ w: preset.length, l: preset.width, rotated: true }];
  } else if (preferredOrient === 'rotated') {
    orientations.reverse();
  }

  const ph = preset.height;
  if (ph > trailer.height + FLOAT_EPS) {
    return null;
  }

  let bestSpot: { x: number; y: number; z: number; rotated: boolean; score: number } | null = null;

  for (const orient of orientations) {
    const pw = orient.w;
    const pl = orient.l;

    if (pw > trailer.width + FLOAT_EPS || pl > trailer.length + FLOAT_EPS) {
      continue;
    }

    const xCoords = new Set<number>([-halfW, halfW - pw]);
    const yCoords = new Set<number>([0]);
    const zCoords = new Set<number>([-halfL]);

    for (const occ of occupied) {
      xCoords.add(occ.x + occ.w / 2);
      xCoords.add(occ.x - occ.w / 2);
      xCoords.add(occ.x - occ.w / 2 - pw);
      xCoords.add(occ.x + occ.w / 2 - pw);

      zCoords.add(occ.z + occ.l / 2);
      zCoords.add(occ.z - occ.l / 2);

      if (allowStacking && occ.stackable) {
        yCoords.add(occ.y + occ.h / 2);
      }
    }

    const sortedY = Array.from(yCoords)
      .filter((y) => y >= -FLOAT_EPS && y + ph <= trailer.height + FLOAT_EPS)
      .sort((a, b) => a - b);
    const sortedZ = Array.from(zCoords)
      .filter((z) => z >= -halfL - FLOAT_EPS && z + pl <= halfL + FLOAT_EPS)
      .sort((a, b) => a - b);
    const sortedX = Array.from(xCoords)
      .filter((x) => x >= -halfW - FLOAT_EPS && x + pw <= halfW + FLOAT_EPS)
      .sort((a, b) => a - b);

    for (const y of sortedY) {
      for (const z of sortedZ) {
        for (const x of sortedX) {
          const cx = x + pw / 2;
          const cy = allowStacking ? y + ph / 2 : ph / 2;
          const cz = z + pl / 2;

          const candidate: BoxBounds = { x: cx, y: cy, z: cz, w: pw, l: pl, h: ph };
          if (!isWithinTrailer(candidate, trailer)) continue;

          let overlaps = false;
          for (const occ of occupied) {
            if (aabbOverlaps(candidate, occ, COLLISION_SKIN)) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) continue;

          if (allowStacking && y > FLOAT_EPS) {
            const boxArea = pw * pl;
            if (computeSupportArea(candidate, occupied, COLLISION_SKIN) < boxArea * MIN_SUPPORT_RATIO) {
              continue;
            }
          }

          const palletFrontZ = cz + pl / 2;
          const resultingMaxZ = Math.max(currentMaxZ, palletFrontZ);
          const score =
            resultingMaxZ * 100000 +
            palletFrontZ * 1000 +
            y * 50 +
            (x + halfW) * 1 +
            (orient.rotated ? 0.001 : 0);

          if (!bestSpot || score < bestSpot.score - FLOAT_EPS) {
            bestSpot = { x: cx, y: cy, z: cz, rotated: orient.rotated, score };
          }
        }
      }
    }
  }

  return bestSpot
    ? { x: bestSpot.x, y: bestSpot.y, z: bestSpot.z, rotated: bestSpot.rotated }
    : null;
}
