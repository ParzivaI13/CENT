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
  computeUsedLength,
  expandPackingItems,
  findSingleSpotGeometry,
  palletDimensionKey,
} from '../packing-geometry';

const EPS = 1e-7;

interface PalletGroup {
  key: string;
  pallets: CargoPreset[];
}

function buildCanonicalGroups(pallets: CargoPreset[]): PalletGroup[] {
  const map = new Map<string, CargoPreset[]>();
  for (const p of pallets) {
    const key = palletDimensionKey(p);
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    bucket.push(p);
  }

  return Array.from(map.entries())
    .sort(([keyA], [keyB]) => (keyA < keyB ? -1 : keyA > keyB ? 1 : 0))
    .map(([key, list]) => ({
      key,
      pallets: canonicalSortPallets(list),
    }));
}

function computeOptimalAsIsRows(count: number, w: number, l: number, trailerWidth: number): number {
  const k1 = Math.floor((trailerWidth + EPS) / w);
  const k2 = Math.floor((trailerWidth + EPS) / l);

  let bestR1 = 0;
  let minLen = Infinity;
  const maxR1 = k1 > 0 ? Math.ceil(count / k1) : 0;

  for (let r1 = 0; r1 <= maxR1; r1++) {
    const rem = Math.max(0, count - r1 * k1);
    const r2 = k2 > 0 ? Math.ceil(rem / k2) : rem > 0 ? 999999 : 0;
    const totalLen = r1 * l + r2 * w;
    if (totalLen < minLen - EPS) {
      minLen = totalLen;
      bestR1 = r1;
    }
  }

  return bestR1;
}

function runRowPartition(
  trailer: TrailerDimensions,
  groups: PalletGroup[],
  backfillWithAnchors: boolean
): { placed: PlacedPallet[]; usedLength: number } {
  const placed: PlacedPallet[] = [];
  const halfW = trailer.width / 2;
  const halfL = trailer.length / 2;
  let cursorZ = -halfL;

  for (const group of groups) {
    const p0 = group.pallets[0];
    if (p0.height > trailer.height + EPS) continue;

    const w = p0.width;
    const l = p0.length;
    const k1 = Math.floor((trailer.width + EPS) / w);
    const k2 = Math.floor((trailer.width + EPS) / l);
    const bestR1 = computeOptimalAsIsRows(group.pallets.length, w, l, trailer.width);
    const countAsIs = bestR1 * k1;

    if (backfillWithAnchors) {
      for (let i = 0; i < group.pallets.length; i++) {
        const preset = group.pallets[i];
        const force = i < countAsIs ? 'forceAsIs' : 'forceRotated';
        const spot = findSingleSpotGeometry(trailer, preset, placed, false, force);
        if (spot) {
          const pw = spot.rotated ? preset.length : preset.width;
          const pl = spot.rotated ? preset.width : preset.length;
          placed.push({
            preset,
            x: spot.x,
            y: preset.height / 2,
            z: spot.z,
            w: pw,
            l: pl,
            h: preset.height,
            stackable: preset.stackable,
            rotated: spot.rotated,
          });
        }
      }
      continue;
    }

    let idx = 0;
    const placeRows = (rowCount: number, perRow: number, pw: number, pl: number, rotated: boolean): void => {
      if (perRow <= 0 || rowCount <= 0) return;
      for (let r = 0; r < rowCount && idx < group.pallets.length; r++) {
        if (cursorZ + pl > halfL + EPS) break;
        for (let c = 0; c < perRow && idx < group.pallets.length; c++) {
          const preset = group.pallets[idx++];
          placed.push({
            preset,
            x: -halfW + c * pw + pw / 2,
            y: preset.height / 2,
            z: cursorZ + pl / 2,
            w: pw,
            l: pl,
            h: preset.height,
            stackable: preset.stackable,
            rotated,
          });
        }
        cursorZ += pl;
      }
    };

    if (bestR1 > 0 && k1 > 0) {
      placeRows(bestR1, k1, w, l, false);
    }

    const remaining = group.pallets.length - idx;
    if (remaining > 0 && k2 > 0) {
      const r2 = Math.ceil(remaining / k2);
      placeRows(r2, k2, l, w, true);
    }
  }

  compactOccupiedZ(placed, trailer, false);
  for (const p of placed) {
    p.y = p.h / 2;
  }

  return {
    placed,
    usedLength: computeUsedLength(placed, trailer.length),
  };
}

export const rowStrip2dAlgorithm: PackingAlgorithm = {
  id: '2d-row-strip',
  nameKey: 'packing.algo.rowStrip2d.name',
  descriptionKey: 'packing.algo.rowStrip2d.desc',
  supportsStacking: false,

  pack(trailer: TrailerDimensions, items: PackingInputItem[]): PackingResult {
    const expanded = canonicalSortPallets(expandPackingItems(items));
    const totalRequested = expanded.length;

    if (totalRequested === 0) {
      return { placed: [], totalRequested: 0, usedLength: 0, algorithmId: this.id };
    }

    const canonicalGroups = buildCanonicalGroups(expanded);
    const areaDescGroups = [...canonicalGroups].sort((a, b) => {
      const pa = a.pallets[0];
      const pb = b.pallets[0];
      const diff = pb.width * pb.length - pa.width * pa.length;
      if (Math.abs(diff) > EPS) return diff;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });

    const groupOrderings = [areaDescGroups, canonicalGroups];

    let best: { placed: PlacedPallet[]; usedLength: number } | null = null;

    for (const groups of groupOrderings) {
      for (const backfill of [false, true]) {
        const candidate = runRowPartition(trailer, groups, backfill);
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
