import {
  CargoPreset,
  PackingAlgorithm,
  PackingInputItem,
  PackingResult,
  PlacedPallet,
  TrailerDimensions,
} from '../../models/cargo.models';
import {
  PreferredOrientation,
  canonicalSortPallets,
  compactOccupiedZ,
  comparePalletsCanonical,
  computeUsedLength,
  expandPackingItems,
  findSingleSpotGeometry,
  palletDimensionKey,
} from '../packing-geometry';

const EPS = 1e-7;

interface SimResult {
  placed: PlacedPallet[];
  usedLength: number;
}

function simulatePacking(
  trailer: TrailerDimensions,
  palletList: CargoPreset[],
  prefOrient?: PreferredOrientation
): SimResult {
  const placed: PlacedPallet[] = [];

  for (const preset of palletList) {
    const spot = findSingleSpotGeometry(trailer, preset, placed, true, prefOrient);
    if (spot) {
      const pw = spot.rotated ? preset.length : preset.width;
      const pl = spot.rotated ? preset.width : preset.length;
      placed.push({
        preset,
        x: spot.x,
        y: spot.y,
        z: spot.z,
        w: pw,
        l: pl,
        h: preset.height,
        stackable: preset.stackable,
        rotated: spot.rotated,
      });
    }
  }

  compactOccupiedZ(placed, trailer, true);
  return {
    placed,
    usedLength: computeUsedLength(placed, trailer.length),
  };
}

function groupPalletsCanonically(pallets: CargoPreset[]): CargoPreset[][] {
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

  return Array.from(groups.entries())
    .sort(([keyA, listA], [keyB, listB]) => {
      const a = listA[0];
      const b = listB[0];
      const areaDiff = b.width * b.length - a.width * a.length;
      if (Math.abs(areaDiff) > EPS) return areaDiff;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    })
    .map(([, list]) => canonicalSortPallets(list));
}

function simulateRowBatched(trailer: TrailerDimensions, palletList: CargoPreset[]): SimResult {
  const placed: PlacedPallet[] = [];
  const groups = groupPalletsCanonically(palletList);

  for (const group of groups) {
    const p0 = group[0];
    const w = p0.width;
    const l = p0.length;
    const k1 = Math.floor((trailer.width + EPS) / w);
    const k2 = Math.floor((trailer.width + EPS) / l);

    let bestR1 = 0;
    let minLen = Infinity;
    const maxR1 = k1 > 0 ? Math.ceil(group.length / k1) : 0;
    for (let r1 = 0; r1 <= maxR1; r1++) {
      const rem = Math.max(0, group.length - r1 * k1);
      const r2 = k2 > 0 ? Math.ceil(rem / k2) : rem > 0 ? 999999 : 0;
      const len = r1 * l + r2 * w;
      if (len < minLen - EPS) {
        minLen = len;
        bestR1 = r1;
      }
    }

    const count1 = bestR1 * k1;
    for (let i = 0; i < group.length; i++) {
      const preset = group[i];
      const force: PreferredOrientation = i < count1 ? 'forceAsIs' : 'forceRotated';
      const spot = findSingleSpotGeometry(trailer, preset, placed, true, force);
      if (spot) {
        const pw = spot.rotated ? preset.length : preset.width;
        const pl = spot.rotated ? preset.width : preset.length;
        placed.push({
          preset,
          x: spot.x,
          y: spot.y,
          z: spot.z,
          w: pw,
          l: pl,
          h: preset.height,
          stackable: preset.stackable,
          rotated: spot.rotated,
        });
      }
    }
  }

  compactOccupiedZ(placed, trailer, true);
  return {
    placed,
    usedLength: computeUsedLength(placed, trailer.length),
  };
}

export const stacking3dAlgorithm: PackingAlgorithm = {
  id: '3d-stacking',
  nameKey: 'packing.algo.stacking3d.name',
  descriptionKey: 'packing.algo.stacking3d.desc',
  supportsStacking: true,

  pack(trailer: TrailerDimensions, items: PackingInputItem[]): PackingResult {
    const canonical = canonicalSortPallets(expandPackingItems(items));
    const totalRequested = canonical.length;

    if (totalRequested === 0) {
      return { placed: [], totalRequested: 0, usedLength: 0, algorithmId: this.id };
    }

    const groupedFlat = groupPalletsCanonically(canonical).flat();

    const strategies: (() => SimResult)[] = [
      // 1. Area desc
      () =>
        simulatePacking(
          trailer,
          [...canonical].sort((a, b) => {
            const diff = b.width * b.length - a.width * a.length;
            return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
          })
        ),
      // 2. Volume desc (canonical order)
      () => simulatePacking(trailer, canonical),
      // 3. Max dimension desc
      () =>
        simulatePacking(
          trailer,
          [...canonical].sort((a, b) => {
            const diff = Math.max(b.width, b.length) - Math.max(a.width, a.length);
            return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
          })
        ),
      // 4. Min dimension desc
      () =>
        simulatePacking(
          trailer,
          [...canonical].sort((a, b) => {
            const diff = Math.min(b.width, b.length) - Math.min(a.width, a.length);
            return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
          })
        ),
      // 5. Grouped by dimensions
      () => simulatePacking(trailer, groupedFlat),
      // 6. Grouped by dimensions with rotated bias
      () => simulatePacking(trailer, groupedFlat, 'rotated'),
      // 7. Stackable first, then area desc
      () =>
        simulatePacking(
          trailer,
          [...canonical].sort((a, b) => {
            if (a.stackable !== b.stackable) return a.stackable ? -1 : 1;
            const diff = b.width * b.length - a.width * a.length;
            return Math.abs(diff) > EPS ? diff : comparePalletsCanonical(a, b);
          })
        ),
      // 8. Forced as-is orientation
      () => simulatePacking(trailer, canonical, 'forceAsIs'),
      // 9. Forced rotated orientation
      () => simulatePacking(trailer, canonical, 'forceRotated'),
      // 10. Optimal row batching
      () => simulateRowBatched(trailer, canonical),
    ];

    let best: SimResult | null = null;
    for (const run of strategies) {
      const candidate = run();
      if (
        !best ||
        candidate.placed.length > best.placed.length ||
        (candidate.placed.length === best.placed.length &&
          candidate.usedLength < best.usedLength - EPS)
      ) {
        best = candidate;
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
