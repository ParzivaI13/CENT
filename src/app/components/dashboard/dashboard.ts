import { Component, inject, OnInit, ViewChild, DestroyRef, ChangeDetectorRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Auth, signOut, user, User } from '@angular/fire/auth';
import { EMPTY, merge, Observable, Subject } from 'rxjs';
import { catchError, debounceTime, switchMap, tap } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ThreeCanvas } from '../three-canvas/three-canvas';
import {
  CargoPreset,
  LayoutSnapshot,
  PackingInputItem,
  PalletListItem,
  TrailerPreset,
} from '../../models/cargo.models';
import { StorageService } from '../../services/storage.service';
import { ExportService } from '../../services/export.service';
import { I18nService } from '../../services/i18n.service';
import { ThemeService } from '../../services/theme.service';
import { PackingRegistryService } from '../../packing/packing-registry.service';
import { randomHexColor } from '../../utils/color.utils';
import { LiveEditorSidebar, CustomPalletRequest } from './live-editor-sidebar/live-editor-sidebar';
import { PalletListSidebar } from './pallet-list-sidebar/pallet-list-sidebar';
import { AutoLoadModal } from './modals/auto-load-modal';
import { HistoryModal } from './modals/history-modal';
import { PresetModals, SaveCargoRequest, SaveTrailerRequest } from './modals/preset-modals';

@Component({
  selector: 'app-dashboard',
  imports: [
    FormsModule,
    ThreeCanvas,
    LiveEditorSidebar,
    PalletListSidebar,
    AutoLoadModal,
    HistoryModal,
    PresetModals,
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.css',
})
export class Dashboard implements OnInit {
  @ViewChild(ThreeCanvas) canvasRef!: ThreeCanvas;

  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly storageService = inject(StorageService);
  private readonly exportService = inject(ExportService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly i18n = inject(I18nService);
  readonly themeService = inject(ThemeService);
  readonly packingRegistry = inject(PackingRegistryService);

  readonly currentUser$: Observable<User | null> = user(this.auth);
  userEmail = '';
  userId = '';

  /** Active view mode — 2D top view by default */
  activeMode: '2d' | '3d' = '2d';

  /** Pop-down selector states */
  showTrailersDropdown = false;
  showCargoDropdown = false;

  /** Modal & Mobile Sidebar states */
  showAddTrailerModal = false;
  showAddCargoModal = false;
  showAutoLoadModal = false;
  showHistoryModal = false;
  showSidebarMobile = false;
  showPalletListMobile = false;

  /** Active trailer */
  activeTrailer: TrailerPreset = {
    id: 'default',
    name: '',
    length: 12.0,
    width: 2.5,
    height: 2.7,
  };

  /** Selection state */
  selectedPalletId: string | null = null;
  edgeRotatePos: { x: number; y: number } | null = null;

  /** Pallet sidebar list */
  palletList: PalletListItem[] = [];

  /** Collections from Firestore */
  trailers: TrailerPreset[] = [];
  cargoTypes: CargoPreset[] = [];
  layoutHistory: LayoutSnapshot[] = [];

  /** Auto Optimize */
  autoOptimizeAll = false;

  /** Live Editor trailer dimensions */
  liveTrailerL = 12.0;
  liveTrailerW = 2.5;
  liveTrailerH = 2.7;

  /** Auto-loadout result */
  autoLoadResult: { placed: number; total: number } | null = null;

  /** Toast notifications */
  toasts: { id: number; message: string; type: 'error' | 'success' | 'warning'; removing?: boolean }[] = [];
  private toastCounter = 0;

  /** Exporting 2D JPG state */
  isExportingJpg = false;

  /** Auto-save layout subject */
  private readonly layoutSave$ = new Subject<LayoutSnapshot>();

  constructor() {
    this.layoutSave$
      .pipe(debounceTime(2000), takeUntilDestroyed())
      .subscribe((snapshot) => {
        if (this.userId) {
          this.storageService.saveLayout(this.userId, snapshot).catch((err) => {
            console.error('[Firestore] Failed to auto-save layout', err);
          });
        }
      });
  }

  ngOnInit(): void {
    this.currentUser$
      .pipe(
        switchMap((u) => {
          if (!u) {
            this.userEmail = this.i18n.t('dashboard.logisticsDriver');
            this.userId = '';
            this.trailers = [];
            this.cargoTypes = [];
            this.layoutHistory = [];
            this.cdr.detectChanges();
            return EMPTY;
          }

          this.userEmail = u.email || this.i18n.t('dashboard.logisticsDriver');
          this.userId = u.uid;
          this.cdr.detectChanges();

          return merge(
            this.storageService.getTrailers(u.uid).pipe(
              tap((data) => {
                this.trailers = data;
                this.cdr.detectChanges();
              }),
              catchError((err) => {
                console.error('[Firestore] Trailers error:', err);
                return EMPTY;
              })
            ),
            this.storageService.getCargoTypes(u.uid).pipe(
              tap((data) => {
                this.cargoTypes = data;
                this.cdr.detectChanges();
              }),
              catchError((err) => {
                console.error('[Firestore] Cargo error:', err);
                return EMPTY;
              })
            ),
            this.storageService.getLayouts(u.uid).pipe(
              tap((data) => {
                this.layoutHistory = data;
                this.cdr.detectChanges();
              }),
              catchError((err) => {
                console.error('[Firestore] Layouts error:', err);
                return EMPTY;
              })
            )
          );
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe();
  }

  async logout(): Promise<void> {
    try {
      await signOut(this.auth);
      this.router.navigate(['/login']);
    } catch (error) {
      console.error('Logout error:', error);
    }
  }

  // ─── Toggle Selectors ────────────────────────────────────

  toggleTrailersDropdown(): void {
    this.showTrailersDropdown = !this.showTrailersDropdown;
    this.showCargoDropdown = false;
  }

  toggleCargoDropdown(): void {
    this.showCargoDropdown = !this.showCargoDropdown;
    this.showTrailersDropdown = false;
  }

  toggleActiveMode(): void {
    this.activeMode = this.activeMode === '2d' ? '3d' : '2d';
  }

  // ─── Scrolling ───────────────────────────────────────────

  onHorizontalScroll(event: WheelEvent): void {
    if (event.deltaY !== 0) {
      const target = event.currentTarget as HTMLElement;
      target.scrollLeft += event.deltaY;
      event.preventDefault();
    }
  }

  // ─── Trailer Selection ───────────────────────────────────

  selectTrailer(t: TrailerPreset): void {
    this.activeTrailer = { ...t };
    this.liveTrailerL = t.length;
    this.liveTrailerW = t.width;
    this.liveTrailerH = t.height;
  }

  selectDefaultTrailer(): void {
    this.activeTrailer = {
      id: 'default',
      name: this.i18n.t('dashboard.defaultTrailer'),
      length: 12.0,
      width: 2.5,
      height: 2.7,
    };
    this.liveTrailerL = 12.0;
    this.liveTrailerW = 2.5;
    this.liveTrailerH = 2.7;
  }

  // ─── Pallet Spawning ─────────────────────────────────────

  spawnFromPreset(c: CargoPreset): void {
    this.canvasRef?.spawnPalletFromPreset(c);
  }

  // ─── Canvas Event Handlers ───────────────────────────────

  onPalletSelected(id: string | null): void {
    this.selectedPalletId = id;
    if (!id) {
      this.edgeRotatePos = null;
    }
  }

  onEdgeHoverRotate(pos: { x: number; y: number } | null): void {
    this.edgeRotatePos = pos;
  }

  onSpawnBlocked(name: string): void {
    this.showToast(this.i18n.t('toast.spawnBlocked', { name }), 'warning');
  }

  onLayoutChanged(snapshot: LayoutSnapshot): void {
    this.layoutSave$.next(snapshot);
  }

  onPalletListChanged(list: PalletListItem[]): void {
    this.palletList = list;
  }

  onSidebarPalletClick(id: string): void {
    this.canvasRef?.selectPalletById(id);
  }

  onSidebarPalletDimChange(item: PalletListItem): void {
    if (!this.canvasRef) return;
    const l = Number(item.length);
    const w = Number(item.width);
    const h = Number(item.height);
    if (l > 0 && w > 0 && h > 0) {
      this.canvasRef.updatePalletDimensionsById(item.id, l, w, h);
    }
  }

  onSidebarPalletNameChange(item: PalletListItem): void {
    this.canvasRef?.updatePalletNameById(item.id, item.name);
  }

  onSidebarPalletColorChange(item: PalletListItem): void {
    this.canvasRef?.updatePalletColor(item.id, item.color);
  }

  deleteSidebarPallet(id: string): void {
    if (!this.canvasRef) return;
    this.canvasRef.deletePalletById(id);
    if (this.selectedPalletId === id) {
      this.selectedPalletId = null;
      this.edgeRotatePos = null;
    }
  }

  // ─── Live Editing Handlers ───────────────────────────────

  onLiveTrailerEdit(): void {
    if (!this.canvasRef) return;
    this.canvasRef.applyTrailerDimensions(this.liveTrailerL, this.liveTrailerW, this.liveTrailerH);
    this.activeTrailer.length = this.liveTrailerL;
    this.activeTrailer.width = this.liveTrailerW;
    this.activeTrailer.height = this.liveTrailerH;
  }

  spawnCustomPallet(req: CustomPalletRequest): void {
    if (!this.canvasRef) return;
    const l = Number(req.length);
    const w = Number(req.width);
    const h = Number(req.height);

    if (!l || !w || !h || l <= 0 || w <= 0 || h <= 0) {
      this.showToast(this.i18n.t('toast.invalidCargoDimensions'), 'error');
      return;
    }

    const palletName = req.name.trim() || this.i18n.t('editor.customPalletTitle');

    const customPreset: CargoPreset = {
      id: this.generateId('custom'),
      name: palletName,
      length: l,
      width: w,
      height: h,
      color: randomHexColor(),
      stackable: req.stackable,
    };

    this.canvasRef.spawnPalletFromPreset(customPreset);
  }

  // ─── Selected Pallet Actions ─────────────────────────────

  rotateSelectedPallet(): void {
    this.canvasRef?.rotateSelected();
  }

  deleteSelectedPallet(): void {
    if (!this.canvasRef) return;
    this.canvasRef.deleteSelected();
    this.selectedPalletId = null;
    this.edgeRotatePos = null;
  }

  clearAllPallets(): void {
    if (!this.canvasRef) return;
    this.canvasRef.resetLoad();
    this.selectedPalletId = null;
    this.edgeRotatePos = null;
  }

  edgeRotate(): void {
    this.canvasRef?.rotateSelected();
  }

  // ─── Modals & Mobile Sidebars ────────────────────────────

  private closeAllOverlays(): void {
    this.showTrailersDropdown = false;
    this.showCargoDropdown = false;
    this.showAddTrailerModal = false;
    this.showAddCargoModal = false;
    this.showAutoLoadModal = false;
    this.showHistoryModal = false;
    this.showSidebarMobile = false;
    this.showPalletListMobile = false;
  }

  toggleSidebarMobile(): void {
    this.showSidebarMobile = !this.showSidebarMobile;
  }

  togglePalletListMobile(): void {
    this.showPalletListMobile = !this.showPalletListMobile;
  }

  openAddTrailerModal(): void {
    this.closeAllOverlays();
    this.showAddTrailerModal = true;
  }

  closeAddTrailerModal(): void {
    this.showAddTrailerModal = false;
  }

  openAddCargoModal(): void {
    this.closeAllOverlays();
    this.showAddCargoModal = true;
  }

  closeAddCargoModal(): void {
    this.showAddCargoModal = false;
  }

  // ─── History / Layout Restore Modal ──────────────────────

  openHistoryModal(): void {
    this.closeAllOverlays();
    this.showHistoryModal = true;
  }

  closeHistoryModal(): void {
    this.showHistoryModal = false;
  }

  restoreLayout(snapshot: LayoutSnapshot): void {
    if (!this.canvasRef) return;
    this.canvasRef.loadFromSnapshot(snapshot, false);
    this.closeHistoryModal();
  }

  // ─── Undo / Redo / Re-optimize ────────────────────────────

  undo(): void {
    this.canvasRef?.undo();
  }

  redo(): void {
    this.canvasRef?.redo();
  }

  reoptimizeScene(): void {
    if (!this.canvasRef || this.palletList.length === 0) return;

    const items: PackingInputItem[] = this.palletList.map((item) => ({
      preset: {
        id: item.id,
        name: item.name,
        length: item.length,
        width: item.width,
        height: item.height,
        color: item.color,
        stackable: item.stackable,
      },
      quantity: 1,
    }));

    this.canvasRef.autoLoadPallets(items);
    this.selectedPalletId = null;
    this.edgeRotatePos = null;
  }

  // ─── Auto-Loadout Modal ───────────────────────────────────

  openAutoLoadModal(): void {
    this.closeAllOverlays();
    this.autoLoadResult = null;
    this.showAutoLoadModal = true;
  }

  closeAutoLoadModal(): void {
    this.showAutoLoadModal = false;
    this.autoLoadResult = null;
  }

  executeAutoLoad(items: PackingInputItem[]): void {
    if (!this.canvasRef || items.length === 0) return;
    this.autoLoadResult = this.canvasRef.autoLoadPallets(items);
    this.selectedPalletId = null;
    this.edgeRotatePos = null;
  }

  // ─── Trailer CRUD ────────────────────────────────────────

  async addTrailer(req: SaveTrailerRequest): Promise<void> {
    if (!req.name.trim()) {
      this.showToast(this.i18n.t('toast.trailerNameRequired'), 'error');
      return;
    }

    const l = Number(req.length);
    const w = Number(req.width);
    const h = Number(req.height);

    if (!l || !w || !h || l <= 0 || w <= 0 || h <= 0 || !isFinite(l) || !isFinite(w) || !isFinite(h)) {
      this.showToast(this.i18n.t('toast.invalidTrailerDimensions'), 'error');
      return;
    }

    if (l > 25 || w > 5 || h > 5) {
      this.showToast(this.i18n.t('toast.trailerDimensionsTooLarge'), 'error');
      return;
    }

    const newPreset: TrailerPreset = {
      id: this.generateId('t'),
      name: req.name,
      length: l,
      width: w,
      height: h,
    };

    this.closeAllOverlays();

    try {
      if (this.userId) {
        await this.storageService.saveTrailer(this.userId, newPreset);
      } else {
        this.trailers.push(newPreset);
      }
    } catch (error) {
      console.error('Failed to save trailer:', error);
      this.trailers.push(newPreset);
    }
  }

  async removeTrailer(id: string, event: Event): Promise<void> {
    event.stopPropagation();
    if (!this.userId) return;
    try {
      await this.storageService.deleteTrailer(this.userId, id);
      if (this.activeTrailer.id === id) {
        this.selectDefaultTrailer();
      }
    } catch (error) {
      console.error('Delete trailer error:', error);
    }
  }

  // ─── Cargo CRUD ──────────────────────────────────────────

  async addCargo(req: SaveCargoRequest): Promise<void> {
    if (!req.name.trim()) {
      this.showToast(this.i18n.t('toast.cargoNameRequired'), 'error');
      return;
    }

    const l = Number(req.length);
    const w = Number(req.width);
    const h = Number(req.height);

    if (!l || !w || !h || l <= 0 || w <= 0 || h <= 0 || !isFinite(l) || !isFinite(w) || !isFinite(h)) {
      this.showToast(this.i18n.t('toast.invalidCargoDimensions'), 'error');
      return;
    }

    if (l > 10 || w > 10 || h > 10) {
      this.showToast(this.i18n.t('toast.cargoDimensionsTooLarge'), 'error');
      return;
    }

    const newPreset: CargoPreset = {
      id: this.generateId('c'),
      name: req.name,
      length: l,
      width: w,
      height: h,
      color: randomHexColor(),
      stackable: req.stackable,
    };

    this.closeAllOverlays();

    try {
      if (this.userId) {
        await this.storageService.saveCargoType(this.userId, newPreset);
      } else {
        this.cargoTypes.push(newPreset);
      }
    } catch (error) {
      console.error('Failed to save cargo:', error);
      this.cargoTypes.push(newPreset);
    }
  }

  async removeCargo(id: string, event: Event): Promise<void> {
    event.stopPropagation();
    if (!this.userId) return;
    try {
      await this.storageService.deleteCargoType(this.userId, id);
    } catch (error) {
      console.error('Delete cargo error:', error);
    }
  }

  // ─── Toast Notifications ─────────────────────────────────

  showToast(message: string, type: 'error' | 'success' | 'warning' = 'error'): void {
    const id = ++this.toastCounter;
    this.toasts.push({ id, message, type });
    setTimeout(() => this.dismissToast(id), 3500);
  }

  dismissToast(id: number): void {
    const toast = this.toasts.find((t) => t.id === id);
    if (toast) {
      toast.removing = true;
      setTimeout(() => {
        this.toasts = this.toasts.filter((t) => t.id !== id);
      }, 250);
    }
  }

  // ─── Export & Import ─────────────────────────────────────

  async export2dJpg(): Promise<void> {
    if (!this.canvasRef) return;
    const pallets = this.canvasRef.getPlacedPalletsData();
    if (pallets.length === 0) {
      this.showToast(this.i18n.t('toast.noPalletsToExport'), 'warning');
      return;
    }

    this.isExportingJpg = true;
    try {
      const count = await this.exportService.exportLoadoutToJpg(this.activeTrailer, pallets);
      this.showToast(this.i18n.t('toast.exportJpgSuccess', { count }), 'success');
    } catch (error) {
      console.error('Failed to export JPG images:', error);
      this.showToast(this.i18n.t('toast.exportJpgError'), 'error');
    } finally {
      this.isExportingJpg = false;
      this.cdr.markForCheck();
    }
  }

  exportPalletListJson(): void {
    if (!this.canvasRef) return;
    const pallets = this.canvasRef.getPlacedPalletsData();
    if (pallets.length === 0) {
      this.showToast(this.i18n.t('toast.noPalletsToExport'), 'warning');
      return;
    }

    try {
      this.exportService.exportPalletListToJson(this.activeTrailer, pallets);
      this.showToast(this.i18n.t('toast.exportJsonSuccess'), 'success');
    } catch (error) {
      console.error('Failed to export JSON:', error);
      this.showToast(this.i18n.t('toast.exportJsonError'), 'error');
    }
  }

  triggerImportJson(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = (event: Event) => {
      this.onJsonFileSelected(event);
    };
    input.click();
  }

  async onJsonFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];

    try {
      const { trailer, layout, count } = await this.exportService.importPalletListFromJson(file);

      if (this.canvasRef) {
        this.canvasRef.suppressNextTrailerReset();
      }

      if (trailer) {
        this.activeTrailer = { ...trailer };
        this.liveTrailerL = trailer.length;
        this.liveTrailerW = trailer.width;
        this.liveTrailerH = trailer.height;
      }

      // Ensure activeTrailer changes propagate to canvas before loading pallets
      this.cdr.detectChanges();

      if (this.canvasRef && layout.pallets.length > 0) {
        const hasSavedCoords = layout.pallets.every(
          (p) =>
            typeof p.x === 'number' &&
            Number.isFinite(p.x) &&
            typeof p.y === 'number' &&
            Number.isFinite(p.y) &&
            typeof p.z === 'number' &&
            Number.isFinite(p.z) &&
            typeof p.rotationY === 'number' &&
            Number.isFinite(p.rotationY)
        );

        this.selectedPalletId = null;
        this.edgeRotatePos = null;

        if (hasSavedCoords) {
          this.canvasRef.loadFromSnapshot(layout, false);
          this.showToast(this.i18n.t('toast.importJsonSuccess', { count: count.toString() }), 'success');
        } else {
          const items: PackingInputItem[] = layout.pallets.map((p) => ({
            preset: { ...p.preset },
            quantity: 1,
          }));
          const result = this.canvasRef.autoLoadPallets(items);

          if (result.placed < result.total) {
            const warnMsg = this.i18n.t('dashboard.modal.partialPlaced', {
              placed: result.placed,
              total: count,
              remaining: count - result.placed,
            });
            this.showToast(warnMsg, 'warning');
          } else {
            this.showToast(this.i18n.t('toast.importJsonSuccess', { count: count.toString() }), 'success');
          }
        }
      }
    } catch (error: any) {
      console.error('Failed to import JSON file:', error);
      const errorMsg = this.i18n.t('toast.importJsonError') + (error?.message ? `: ${error.message}` : '');
      this.showToast(errorMsg, 'error');
    } finally {
      input.value = '';
      this.cdr.markForCheck();
    }
  }

  // ─── Helpers ─────────────────────────────────────────────

  private generateId(prefix: string): string {
    return `${prefix}-${crypto.randomUUID().substring(0, 8)}`;
  }
}
