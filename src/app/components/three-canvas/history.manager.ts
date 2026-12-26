import { LayoutSnapshot } from '../../models/cargo.models';

/**
 * Encapsulates undo/redo history with deep-cloned snapshots so in-place
 * mutations to pallet presets cannot corrupt stored history entries.
 */
export class HistoryManager {
  private past: LayoutSnapshot[] = [];
  private future: LayoutSnapshot[] = [];
  private lastSnapshot: LayoutSnapshot | null = null;

  /** When true, calls to push() are ignored (e.g. during undo/redo or reverted packs). */
  isHistoryAction = false;

  constructor(private readonly maxEntries = 50) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  setLastSnapshot(snapshot: LayoutSnapshot): void {
    this.lastSnapshot = this.cloneSnapshot(snapshot);
  }

  /**
   * Records a post-mutation snapshot. Pushes the previous lastSnapshot onto
   * the undo stack if anything changed, clears the redo stack, and returns a
   * clone of the new current snapshot (or null if skipped/suppressed).
   */
  push(current: LayoutSnapshot): LayoutSnapshot | null {
    if (this.isHistoryAction) return null;

    if (this.lastSnapshot && this.snapshotsEqual(this.lastSnapshot, current)) {
      return null;
    }

    if (this.lastSnapshot) {
      this.past.push(this.lastSnapshot);
      if (this.past.length > this.maxEntries) {
        this.past.shift();
      }
      this.future = [];
    }

    this.lastSnapshot = this.cloneSnapshot(current);
    return this.cloneSnapshot(current);
  }

  undo(current: LayoutSnapshot): LayoutSnapshot | null {
    if (this.past.length === 0) return null;

    this.future.push(this.cloneSnapshot(current));
    const previous = this.past.pop()!;
    return this.cloneSnapshot(previous);
  }

  redo(current: LayoutSnapshot): LayoutSnapshot | null {
    if (this.future.length === 0) return null;

    this.past.push(this.cloneSnapshot(current));
    if (this.past.length > this.maxEntries) {
      this.past.shift();
    }
    const next = this.future.pop()!;
    return this.cloneSnapshot(next);
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.lastSnapshot = null;
  }

  snapshotsEqual(a: LayoutSnapshot, b: LayoutSnapshot): boolean {
    if (a.pallets.length !== b.pallets.length) return false;
    for (let i = 0; i < a.pallets.length; i++) {
      const pa = a.pallets[i];
      const pb = b.pallets[i];
      if (pa.id !== pb.id) return false;
      if (pa.number !== pb.number) return false;
      if (pa.preset.name !== pb.preset.name) return false;
      if (pa.x !== pb.x || pa.y !== pb.y || pa.z !== pb.z) return false;
      if (pa.rotationY !== pb.rotationY) return false;
      if (pa.preset.color !== pb.preset.color) return false;
      if (
        pa.preset.length !== pb.preset.length ||
        pa.preset.width !== pb.preset.width ||
        pa.preset.height !== pb.preset.height ||
        pa.preset.stackable !== pb.preset.stackable
      ) {
        return false;
      }
    }
    return true;
  }

  cloneSnapshot(snapshot: LayoutSnapshot): LayoutSnapshot {
    return {
      id: snapshot.id,
      timestamp: snapshot.timestamp,
      pallets: snapshot.pallets.map(p => ({
        ...p,
        preset: { ...p.preset },
      })),
    };
  }
}
