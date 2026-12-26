import { Injectable, computed, signal } from '@angular/core';
import {
  CargoPreset,
  OccupiedBox,
  PackingAlgorithm,
  PackingInputItem,
  PackingResult,
  TrailerDimensions,
} from '../models/cargo.models';
import { findSingleSpotGeometry } from './packing-geometry';
import { maxrects2dAlgorithm } from './algorithms/maxrects-2d.algorithm';
import { rowStrip2dAlgorithm } from './algorithms/row-strip-2d.algorithm';
import { stacking3dAlgorithm } from './algorithms/stacking-3d.algorithm';

const STORAGE_KEY = 'cent-packing-algo';
const DEFAULT_ALGO_ID = '2d-maxrects';

@Injectable({ providedIn: 'root' })
export class PackingRegistryService {
  readonly algorithms = signal<readonly PackingAlgorithm[]>([
    maxrects2dAlgorithm,
    rowStrip2dAlgorithm,
    stacking3dAlgorithm,
  ]);

  readonly selectedAlgorithmId = signal<string>(this.resolveInitialAlgorithmId());

  readonly selectedAlgorithm = computed<PackingAlgorithm>(() => {
    const list = this.algorithms();
    const id = this.selectedAlgorithmId();
    return list.find((a) => a.id === id) ?? list[0];
  });

  selectAlgorithm(id: string): void {
    const list = this.algorithms();
    if (!list.some((a) => a.id === id)) {
      return;
    }
    this.selectedAlgorithmId.set(id);
    this.persistAlgorithmId(id);
  }

  registerAlgorithm(algo: PackingAlgorithm): void {
    this.algorithms.update((current) => {
      const idx = current.findIndex((a) => a.id === algo.id);
      if (idx >= 0) {
        const next = [...current];
        next[idx] = algo;
        return next;
      }
      return [...current, algo];
    });
  }

  pack(
    trailer: TrailerDimensions,
    items: PackingInputItem[],
    algorithmId?: string
  ): PackingResult {
    const algo = algorithmId
      ? this.algorithms().find((a) => a.id === algorithmId) ?? this.selectedAlgorithm()
      : this.selectedAlgorithm();
    return algo.pack(trailer, items);
  }

  findSingleSpot(
    trailer: TrailerDimensions,
    preset: CargoPreset,
    occupied: OccupiedBox[],
    allowStacking: boolean
  ): { x: number; y: number; z: number; rotated: boolean } | null {
    return findSingleSpotGeometry(trailer, preset, occupied, allowStacking);
  }

  private resolveInitialAlgorithmId(): string {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved && this.algorithms().some((a) => a.id === saved)) {
          return saved;
        }
      }
    } catch {
      // Ignore storage access errors
    }
    return DEFAULT_ALGO_ID;
  }

  private persistAlgorithmId(id: string): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, id);
      }
    } catch {
      // Ignore storage access errors
    }
  }
}
