import {
  CargoPreset,
  PackingAlgorithm,
  PackingInputItem,
  PackingResult,
  PlacedPallet,
  TrailerDimensions,
} from '../../models/cargo.models';
import {
  canonicalSortPallets,
  compactOccupiedZ,
  comparePalletsCanonical,
  computeUsedLength,
  expandPackingItems,
  palletDimensionKey,
} from '../packing-geometry';

interface FreeRect {
  x: number;
  z: number;
  w: number;
  l: number;
}

type Heuristic = 'bssf' | 'baf';

const EPS = 1e-7;

function compareRects(a: FreeRect, b: FreeRect): number {
  if (Math.abs(a.z - b.z) > EPS) return a.z - b.z;
  if (Math.abs(a.x - b.x) > EPS) return a.x - b.x;
  if (Math.abs(a.w - b.w) > EPS) return a.w - b.w;
  return a.l - b.l;
}

function isContainedIn(a: FreeRect, b: FreeRect): boolean {
  return (
    a.x >= b.x - EPS &&
    a.z >= b.z - EPS &&
    a.x + a.w <= b.x + b.w + EPS &&
    a.z + a.l <= b.z + b.l + EPS
  );
}

function splitFreeRect(free: FreeRect, placed: FreeRect): FreeRect[] {
  if (
    placed.x >= free.x + free.w - EPS ||
    placed.x + placed.w <= free.x + EPS ||
    placed.z >= free.z + free.l - EPS ||
    placed.z + placed.l <= free.z + EPS
  ) {
    return [free];
  }

  const results: FreeRect[] = [];

  // Left slice
  if (placed.x > free.x + EPS) {
    results.push({ x: free.x, z: free.z, w: placed.x - free.x, l: free.l });
  }
  // Right slice
  if (placed.x + placed.w < free.x + free.w - EPS) {
    results.push({
      x: placed.x + placed.w,
      z: free.z,
      w: free.x + free.w - (placed.x + placed.w),
      l: free.l,
    });
  }
  // Back slice (smaller Z)
  if (placed.z > free.z + EPS) {
    results.push({ x: free.x, z: free.z, w: free.w, l: placed.z - free.z });
  }
  // Front slice (larger Z)
  if (placed.z + placed.l < free.z + free.l - EPS) {
    results.push({
      x: free.x,
      z: placed.z + placed.l,
      w: free.w,
      l: free.z + free.l - (placed.z + placed.l),
    });
  }

  return results;
}

function pruneFreeRects(rects: FreeRect[]): FreeRect[] {
  const kept: FreeRect[] = [];
  for (let i = 0; i < rects.length; i++) {
    let contained = false;
    for (let j = 0; j < rects.length; j++) {
      if (i === j) continue;
      if (isContainedIn(rects[i], rects[j])) {
        // Avoid dropping both identical rectangles
        if (
          Math.abs(rects[i].x - rects[j].x) < EPS &&
          Math.abs(rects[i].z - rects[j].z) < EPS &&
          Math.abs(rects[i].w - rects[j].w) < EPS &&
          Math.abs(rects[i].l - rects[j].l) < EPS &&
          i < j
        ) {
          continue;
        }
        contained = true;
        break;
      }
    }
    if (!contained) {
      kept.push(rects[i]);
    }
  }
  kept.sort(compareRects);
  return kept;
}

function runMaxRects(
  trailer: TrailerDimensions,
  orderedPallets: CargoPreset[],
  heuristic: Heuristic
): { placed: PlacedPallet[]; usedLength: number } {
  const halfW = trailer.width / 2;
  const halfL = trailer.length / 2;
  let freeRects: FreeRect[] = [{ x: 0, z: 0, w: trailer.width, l: trailer.length }];
  const placed: PlacedPallet[] = [];

  for (const preset of orderedPallets) {
    if (preset.height > trailer.height + EPS) continue;

    const orientations = [
      { w: preset.width, l: preset.length, rotated: false },
      { w: preset.length, l: preset.width, rotated: true },
    ];

    let bestScore1 = Infinity;
    let bestScore2 = Infinity;
    let bestScore3 = Infinity;
    let bestScore4 = Infinity;
    let bestScore5 = Infinity;
    let bestNode: { x: number; z: number; w: number; l: number; rotated: boolean } | null = null;

    for (const rect of freeRects) {
      for (const orient of orientations) {
        if (orient.w > rect.w + EPS || orient.l > rect.l + EPS) continue;

        const leftoverW = Math.max(0, rect.w - orient.w);
        const leftoverL = Math.max(0, rect.l - orient.l);
        const shortSide = Math.min(leftoverW, leftoverL);
        const longSide = Math.max(leftoverW, leftoverL);
        const areaFit = Math.max(0, rect.w * rect.l - orient.w * orient.l);

        const s1 = heuristic === 'bssf' ? shortSide : areaFit;
        const s2 = heuristic === 'bssf' ? longSide : shortSide;
        const s3 = rect.z;
        const s4 = rect.x;
        const s5 = orient.rotated ? 1 : 0;

        const isBetter =
          s1 < bestScore1 - EPS ||
          (Math.abs(s1 - bestScore1) <= EPS &&
            (s2 < bestScore2 - EPS ||
              (Math.abs(s2 - bestScore2) <= EPS &&
                (s3 < bestScore3 - EPS ||
                  (Math.abs(s3 - bestScore3) <= EPS &&
                    (s4 < bestScore4 - EPS ||
                      (Math.abs(s4 - bestScore4) <= EPS && s5 < bestScore5)))))));

        if (isBetter) {
          bestScore1 = s1;
          bestScore2 = s2;
          bestScore3 = s3;
          bestScore4 = s4;
          bestScore5 = s5;
          bestNode = { x: rect.x, z: rect.z, w: orient.w, l: orient.l, rotated: orient.rotated };
        }
      }
    }

    if (!bestNode) continue;

    // Clamp to avoid tiny floating-point overshoot beyond trailer walls
    const nodeX = Math.max(0, Math.min(trailer.width - bestNode.w, bestNode.x));
    const nodeZ = Math.max(0, Math.min(trailer.length - bestNode.l, bestNode.z));
    const usedRect: FreeRect = { x: nodeX, z: nodeZ, w: bestNode.w, l: bestNode.l };

    placed.push({
      preset,
      x: -halfW + nodeX + bestNode.w / 2,
      y: preset.height / 2,
      z: -halfL + nodeZ + bestNode.l / 2,
      w: bestNode.w,
      l: bestNode.l,
      h: preset.height,
      stackable: preset.stackable,
      rotated: bestNode.rotated,
    });

    const nextFree: FreeRect[] = [];
    for (const free of freeRects) {
      const splits = splitFreeRect(free, usedRect);
      for (const s of splits) {
        if (s.w > EPS && s.l > EPS) {
          nextFree.push(s);
        }
      }
    }
    freeRects = pruneFreeRects(nextFree);
  }

  compactOccupiedZ(placed, trailer, false);
  // Enforce exact floor Y coordinate for 2D top-view packing
  for (const p of placed) {
    p.y = p.h / 2;
  }

  return {
    placed,
    usedLength: computeUsedLength(placed, trailer.length),
  };
}

function groupByDimensions(pallets: CargoPreset[]): CargoPreset[] {
  const groups = new Map<string, CargoPreset[]>();
  for (const p of pallets) {
    const key = palletDimensionKey(p);
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = [];
      groups.set(key, bucket);
    }
    bucket.push(p);
  }

  const orderedEntries = Array.from(groups.entries()).sort(([keyA, listA], [keyB, listB]) => {
    const a = listA[0];
    const b = listB[0];
    const areaDiff = b.width * b.length - a.width * a.length;
    if (Math.abs(areaDiff) > EPS) return areaDiff;
    const countDiff = listB.length - listA.length;
    if (countDiff !== 0) return countDiff;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });

  const result: CargoPreset[] = [];
  for (const [, list] of orderedEntries) {
    result.push(...canonicalSortPallets(list));
  }
  return result;
}

export const maxrects2dAlgorithm: PackingAlgorithm = {
  id: '2d-maxrects',
  nameKey: 'packing.algo.maxrects2d.name',
  descriptionKey: 'packing.algo.maxrects2d.desc',
  supportsStacking: false,

  pack(trailer: TrailerDimensions, items: PackingInputItem[]): PackingResult {
    const expanded = canonicalSortPallets(expandPackingItems(items));
    const totalRequested = expanded.length;

    if (totalRequested === 0) {
      return { placed: [], totalRequested: 0, usedLength: 0, algorithmId: this.id };
    }

    const orderings: CargoPreset[][] = [
      // 1. Area desc
      [...expanded].sort((a, b) => {
        const diff = b.width * b.length - a.width * a.length;
        return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
      }),
      // 2. Max dimension desc
      [...expanded].sort((a, b) => {
        const diff = Math.max(b.width, b.length) - Math.max(a.width, a.length);
        return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
      }),
      // 3. Min dimension desc
      [...expanded].sort((a, b) => {
        const diff = Math.min(b.width, b.length) - Math.min(a.width, a.length);
        return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
      }),
      // 4. Grouped by dimensions
      groupByDimensions(expanded),
    ];

    const heuristics: Heuristic[] = ['bssf', 'baf'];

    let best: { placed: PlacedPallet[]; usedLength: number } | null = null;

    for (const ordered of orderings) {
      for (const heuristic of heuristics) {
        const candidate = runMaxRects(trailer, ordered, heuristic);
        if (
          !best ||
          candidate.placed.length > best.placed.length ||
          (candidate.placed.length === best.placed.length &&
            candidate.usedLength < best.usedLength - EPS)
        ) {
          best = candidate;
        }
      }
    }

    return {
      placed: best ? best.placed : [],
      totalRequested,
      usedLength: best ? best.usedLength : 0,
      algorithmId: this.id,
    };
  },
};
