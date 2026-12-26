import {
  Component, ElementRef, OnDestroy, ViewChild, AfterViewInit,
  Input, Output, EventEmitter, OnChanges, SimpleChanges, inject, effect
} from '@angular/core';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  CargoPreset,
  LayoutPalletInfo,
  LayoutSnapshot,
  OccupiedBox,
  PackingInputItem,
  PalletListItem,
  PlacedPalletExportData,
  TrailerDimensions,
  TrailerPreset,
} from '../../models/cargo.models';
import { PackingRegistryService } from '../../packing/packing-registry.service';
import { ensureHexColor, randomHexColor } from '../../utils/color.utils';
import { ThemeService } from '../../services/theme.service';
import { I18nService } from '../../services/i18n.service';
import { HistoryManager } from './history.manager';
import { ProgressBarController } from './progress-bar.controller';

export type { PalletListItem, PlacedPalletExportData } from '../../models/cargo.models';

interface PalletMeshBundle {
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
  preset: CargoPreset;
}

@Component({
  selector: 'app-three-canvas',
  imports: [],
  templateUrl: './three-canvas.html',
  styleUrl: './three-canvas.css',
})
export class ThreeCanvas implements OnDestroy, AfterViewInit, OnChanges {
  @ViewChild('rendererCanvas', { static: true }) rendererCanvas!: ElementRef<HTMLCanvasElement>;

  @Input() activeMode: '2d' | '3d' = '2d';
  @Input() activeTrailer: TrailerPreset | null = null;
  @Input() autoOptimizeAll = false;

  @Output() palletSelected = new EventEmitter<string | null>();
  @Output() edgeHoverRotate = new EventEmitter<{ x: number; y: number } | null>();
  @Output() spawnBlocked = new EventEmitter<string>();
  @Output() palletListChanged = new EventEmitter<PalletListItem[]>();
  @Output() layoutChanged = new EventEmitter<LayoutSnapshot>();

  private readonly themeService = inject(ThemeService);
  private readonly packingRegistry = inject(PackingRegistryService);
  readonly i18n = inject(I18nService);

  selectedPalletId: string | null = null;
  private palletCounter = 0;
  private palletNumbers = new Map<string, number>();

  // Three.js core
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private perspCamera!: THREE.PerspectiveCamera;
  private orthoCamera!: THREE.OrthographicCamera;
  private orbitControls!: OrbitControls;
  private animationFrameId: number | null = null;

  // Extracted controllers
  private readonly history = new HistoryManager(50);
  private readonly progressBar = new ProgressBarController();

  /** Returns whichever camera is currently active based on mode */
  private get camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.activeMode === '2d' ? this.orthoCamera : this.perspCamera;
  }

  // Trailer meshes
  private trailerBox?: THREE.Mesh;
  private trailerOutline?: THREE.LineSegments;
  private cab?: THREE.Mesh;
  private floorMesh?: THREE.Mesh;
  private gridHelper?: THREE.GridHelper;

  // Pallets
  private pallets: Map<string, PalletMeshBundle> = new Map();

  // Dragging
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2();
  private dragPlane = new THREE.Plane();
  private draggedBundle: PalletMeshBundle | null = null;
  private dragOffset = new THREE.Vector3();
  private isDragging = false;
  private previousPosition = new THREE.Vector3();
  private pointerDownPos = new THREE.Vector2();
  private pointerDownTime = 0;

  // Trailer dims
  trailerL = 12.0;
  trailerW = 2.5;
  trailerH = 2.7;

  // Edge colors
  private readonly EDGE_COLOR_DEFAULT = 0x888888;
  private readonly EDGE_COLOR_SELECTED = 0x00d4ff;
  private readonly EDGE_COLOR_OUTSIDE = 0xf59e0b;

  // Collision, bounds, and outside staging constants
  private readonly COLLISION_SKIN = 0.02; // 2cm skin prevents false collisions on adjacent/flush pallets
  private readonly BOUNDS_TOLERANCE = 0.1; // 10cm tolerance prevents float rounding & clamped borders snapping back
  private readonly WALL_BREAKAWAY = 0.45; // meters past inner wall before a pallet breaks free outside the trailer
  private readonly STAGE_LIMIT = 14.0; // outer staging arena bound on X and Z so pallets stay on the 30x30 grid
  private isDraggedOutside = false;

  // Bound event handlers (for proper cleanup)
  private readonly boundOnResize = this.onWindowResize.bind(this);
  private readonly boundOnPointerDown = this.onPointerDown.bind(this);
  private readonly boundOnPointerMove = this.onPointerMove.bind(this);
  private readonly boundOnPointerUp = this.onPointerUp.bind(this);

  private suppressTrailerReset = false;

  constructor() {
    effect(() => {
      const isDark = this.themeService.theme() === 'dark';
      this.applyThemeColors(isDark);
    });
  }

  ngAfterViewInit(): void {
    this.initThree();
    this.createTrailerEnvironment();
    this.progressBar.init(this.scene, this.trailerW, this.trailerL, this.themeService.theme() === 'dark');
    this.configureCameraAndControls(false);
    this.animate();
    this.history.setLastSnapshot(this.getSnapshot());
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['activeMode'] && !changes['activeMode'].firstChange) {
      this.handleModeChange();
    }
    if (changes['activeTrailer'] && !changes['activeTrailer'].firstChange) {
      this.applyTrailerPreset();
    }
  }

  ngOnDestroy(): void {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    window.removeEventListener('resize', this.boundOnResize);
    const canvas = this.rendererCanvas?.nativeElement;
    if (canvas) {
      canvas.removeEventListener('pointerdown', this.boundOnPointerDown);
      canvas.removeEventListener('pointermove', this.boundOnPointerMove);
      canvas.removeEventListener('pointerup', this.boundOnPointerUp);
    }

    this.pallets.forEach(bundle => this.disposeBundle(bundle));
    this.pallets.clear();
    this.disposeTrailerEnvironment();

    if (this.gridHelper) {
      this.scene?.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
      this.disposeMaterial(this.gridHelper.material);
      this.gridHelper = undefined;
    }

    this.progressBar.dispose();
    this.orbitControls?.dispose();
    this.renderer?.dispose();
  }

  // ─── PUBLIC API ───────────────────────────────────────────

  /** Save previous state to history and capture current state.
   *  Always call AFTER the mutation — pushes the pre-mutation snapshot
   *  then records the new current state. */
  pushHistory(): void {
    const committed = this.history.push(this.getSnapshot());
    if (committed) {
      this.layoutChanged.emit(committed);
    }
  }

  undo(): void {
    const previous = this.history.undo(this.getSnapshot());
    if (!previous) return;
    this.loadFromSnapshot(previous, true);
    this.history.setLastSnapshot(this.getSnapshot());
  }

  redo(): void {
    const next = this.history.redo(this.getSnapshot());
    if (!next) return;
    this.loadFromSnapshot(next, true);
    this.history.setLastSnapshot(this.getSnapshot());
  }

  getSnapshot(): LayoutSnapshot {
    const pallets: LayoutPalletInfo[] = [];
    this.pallets.forEach((bundle, id) => {
      pallets.push({
        id,
        number: this.palletNumbers.get(id),
        preset: { ...bundle.preset },
        x: bundle.mesh.position.x,
        y: bundle.mesh.position.y,
        z: bundle.mesh.position.z,
        rotationY: bundle.mesh.rotation.y,
      });
    });
    return { id: Date.now().toString(), timestamp: Date.now(), pallets };
  }

  loadFromSnapshot(snapshot: LayoutSnapshot, fromHistory = false): void {
    const prevSuppressed = this.history.isHistoryAction;
    this.history.isHistoryAction = true;
    try {
      this.applySnapshot(snapshot);
    } finally {
      this.history.isHistoryAction = prevSuppressed;
    }

    if (!fromHistory) {
      this.pushHistory();
    } else {
      this.layoutChanged.emit(snapshot);
    }
  }

  /** Spawn a pallet from a saved preset (called by parent Dashboard) */
  spawnPalletFromPreset(preset: CargoPreset): void {
    if (this.autoOptimizeAll) {
      const previousSnapshot = this.getSnapshot();
      const items: PackingInputItem[] = Array.from(this.pallets.values()).map(b => ({
        preset: { ...b.preset },
        quantity: 1,
      }));
      items.push({ preset: { ...preset }, quantity: 1 });

      const prevSuppressed = this.history.isHistoryAction;
      this.history.isHistoryAction = true;
      try {
        const result = this.autoLoadPallets(items);
        if (result.placed < result.total) {
          this.applySnapshot(previousSnapshot);
          this.spawnBlocked.emit(preset.name);
          return;
        }
      } finally {
        this.history.isHistoryAction = prevSuppressed;
      }

      this.pushHistory();
      return;
    }

    // Find a valid spot FIRST so counter/numbers stay untouched on failure
    const spot = this.findOptimalSpot(preset);
    if (!spot) {
      this.spawnBlocked.emit(preset.name);
      return;
    }

    const id = 'pallet-' + crypto.randomUUID().substring(0, 8);
    const palletNum = ++this.palletCounter;
    this.palletNumbers.set(id, palletNum);
    const spawnColor = randomHexColor();

    const bundle = this.buildPalletMesh(preset, spot.rotated, spawnColor, id);
    const mesh = bundle.mesh;
    mesh.position.set(spot.x, spot.y, spot.z);
    mesh.rotation.y = spot.rotated ? Math.PI / 2 : 0;

    this.scene.add(mesh);
    this.pallets.set(id, bundle);

    this.selectPalletById(id);
    this.emitPalletList();
    this.pushHistory();
    this.updateProgressBar();
  }

  /** Rotate the currently selected pallet by 90° if space permits */
  rotateSelected(): boolean {
    if (!this.selectedPalletId) return false;
    const bundle = this.pallets.get(this.selectedPalletId);
    if (!bundle) return false;

    const { mesh, preset } = bundle;
    const prevRotY = mesh.rotation.y;
    const prevPos = mesh.position.clone();
    const prevW = mesh.userData['width'];
    const prevL = mesh.userData['length'];

    // Normalize rotation.y cleanly between 0 and Math.PI / 2
    const wasInside = this.isPalletInsideTrailer(mesh);
    const nextRotY = this.isRotated90(prevRotY) ? 0 : Math.PI / 2;
    const rotated = this.isRotated90(nextRotY);

    mesh.rotation.y = nextRotY;
    mesh.userData['width'] = rotated ? preset.length : preset.width;
    mesh.userData['length'] = rotated ? preset.width : preset.length;

    if (!this.tryPlaceRotatedPallet(mesh, prevPos, wasInside)) {
      mesh.rotation.y = prevRotY;
      mesh.position.copy(prevPos);
      mesh.userData['width'] = prevW;
      mesh.userData['length'] = prevL;
      return false;
    }

    this.updatePalletVisualState(bundle);
    this.pushHistory();
    this.updateProgressBar();
    this.emitRotateButtonForSelected();
    return true;
  }

  private tryPlaceRotatedPallet(mesh: THREE.Mesh, prevPos: THREE.Vector3, wasInside: boolean): boolean {
    const isValid = () => !this.checkAABBOverlap(mesh) && (!wasInside || !this.isOutOfBounds(mesh));

    mesh.position.copy(prevPos);
    if (wasInside) {
      this.clampObjectToTrailer(mesh);
    }
    if (isValid()) {
      return true;
    }

    const meshId = mesh.userData['id'];
    const newW = mesh.userData['width'] || 1.0;
    const newL = mesh.userData['length'] || 1.2;
    const h1 = mesh.userData['height'] || 1.6;
    const maxShift = Math.max(newW, newL) + 0.1;

    const candidateX = new Set<number>([prevPos.x]);
    const candidateZ = new Set<number>([prevPos.z]);

    const addIfNear = (set: Set<number>, val: number, origin: number) => {
      if (Math.abs(val - origin) <= maxShift) {
        set.add(val);
      }
    };

    if (wasInside) {
      const halfWidthLimit = Math.max(0, this.trailerW / 2 - newW / 2);
      const halfLengthLimit = Math.max(0, this.trailerL / 2 - newL / 2);
      addIfNear(candidateX, halfWidthLimit, prevPos.x);
      addIfNear(candidateX, -halfWidthLimit, prevPos.x);
      addIfNear(candidateZ, halfLengthLimit, prevPos.z);
      addIfNear(candidateZ, -halfLengthLimit, prevPos.z);
    }

    this.pallets.forEach(bundle => {
      if (bundle.mesh.userData['id'] === meshId) return;
      const other = bundle.mesh;
      const otherW = other.userData['width'] || 1.0;
      const otherL = other.userData['length'] || 1.2;
      const h2 = other.userData['height'] || 1.6;

      if (Math.abs(mesh.position.y - other.position.y) >= (h1 / 2 + h2 / 2 - this.COLLISION_SKIN)) {
        return;
      }

      addIfNear(candidateX, other.position.x + otherW / 2 + newW / 2, prevPos.x);
      addIfNear(candidateX, other.position.x - otherW / 2 - newW / 2, prevPos.x);
      addIfNear(candidateZ, other.position.z + otherL / 2 + newL / 2, prevPos.z);
      addIfNear(candidateZ, other.position.z - otherL / 2 - newL / 2, prevPos.z);
    });

    let best: { x: number; z: number; distSq: number } | null = null;

    for (const cx of candidateX) {
      for (const cz of candidateZ) {
        mesh.position.x = cx;
        mesh.position.z = cz;
        if (wasInside) {
          this.clampObjectToTrailer(mesh);
        }

        const dx = mesh.position.x - prevPos.x;
        const dz = mesh.position.z - prevPos.z;
        if (Math.abs(dx) > maxShift || Math.abs(dz) > maxShift) continue;

        if (isValid()) {
          const distSq = dx * dx + dz * dz;
          if (!best || distSq < best.distSq) {
            best = { x: mesh.position.x, z: mesh.position.z, distSq };
          }
        }
      }
    }

    if (best) {
      mesh.position.x = best.x;
      mesh.position.z = best.z;
      return true;
    }

    return false;
  }

  /** Delete the currently selected pallet */
  deleteSelected(): void {
    if (!this.selectedPalletId) return;
    const bundle = this.pallets.get(this.selectedPalletId);
    if (bundle) {
      this.disposeBundle(bundle);
      this.pallets.delete(this.selectedPalletId);
    }
    this.selectedPalletId = null;
    this.palletSelected.emit(null);
    this.emitPalletList();
    this.pushHistory();
    this.updateProgressBar();
  }

  /** Clear all cargo */
  resetLoad(): void {
    this.selectedPalletId = null;
    this.draggedBundle = null;
    this.isDragging = false;

    this.pallets.forEach(bundle => {
      this.disposeBundle(bundle);
    });

    this.pallets.clear();
    this.palletNumbers.clear();
    this.palletCounter = 0;
    this.palletSelected.emit(null);
    this.emitPalletList();
    if (!this.history.isHistoryAction) {
      this.pushHistory();
    }
    this.updateProgressBar();
  }

  /** Call before changing activeTrailer to prevent applyTrailerPreset from wiping pallets (e.g. during JSON import) */
  suppressNextTrailerReset(): void {
    this.suppressTrailerReset = true;
  }

  /** Live update trailer dimensions without clearing pallets */
  applyTrailerDimensions(l: number, w: number, h: number): void {
    if (!this.trailerBox) return;
    this.trailerL = l;
    this.trailerW = w;
    this.trailerH = h;

    this.disposeTrailerEnvironment();
    this.createTrailerEnvironment();
    this.updateProgressBar();
    if (this.activeMode === '2d') {
      this.updateOrthoFrustum();
    }
  }

  selectPalletById(id: string | null): void {
    const prevId = this.selectedPalletId;
    this.selectedPalletId = id;

    if (prevId) {
      const prev = this.pallets.get(prevId);
      if (prev) {
        this.updatePalletVisualState(prev);
      }
    }

    if (id) {
      const cur = this.pallets.get(id);
      if (cur) {
        this.updatePalletVisualState(cur);
      }
    }

    this.palletSelected.emit(id);
  }

  /** Auto-load pallets using the active algorithm in PackingRegistryService. */
  autoLoadPallets(items: PackingInputItem[]): { placed: number; total: number } {
    const prevSuppressed = this.history.isHistoryAction;
    this.history.isHistoryAction = true;
    try {
      this.resetLoad();
    } finally {
      this.history.isHistoryAction = prevSuppressed;
    }

    const result = this.packingRegistry.pack(this.getTrailerDimensions(), items);
    for (const item of result.placed) {
      this.spawnPalletAt(item.preset, item.x, item.y, item.z, item.rotated);
    }

    this.emitPalletList();
    this.pushHistory();
    this.updateProgressBar();
    return { placed: result.placed.length, total: result.totalRequested };
  }

  // ─── PUBLIC API: Pallet List & Editing ────────────────────

  getPalletList(): PalletListItem[] {
    const list: PalletListItem[] = [];
    this.pallets.forEach((bundle, id) => {
      list.push({
        id,
        number: this.palletNumbers.get(id) ?? 0,
        name: bundle.preset.name,
        length: bundle.preset.length,
        width: bundle.preset.width,
        height: bundle.preset.height,
        color: bundle.preset.color,
        stackable: bundle.preset.stackable,
      });
    });
    list.sort((a, b) => a.number - b.number);
    return list;
  }

  getPlacedPalletsData(): PlacedPalletExportData[] {
    const list: PlacedPalletExportData[] = [];
    this.pallets.forEach((bundle, id) => {
      const m = bundle.mesh;
      list.push({
        id,
        number: this.palletNumbers.get(id) ?? 0,
        name: bundle.preset.name,
        x: m.position.x,
        y: m.position.y,
        z: m.position.z,
        width: m.userData['width'] || bundle.preset.width,
        length: m.userData['length'] || bundle.preset.length,
        height: m.userData['height'] || bundle.preset.height,
        presetWidth: bundle.preset.width,
        presetLength: bundle.preset.length,
        color: bundle.preset.color,
        stackable: bundle.preset.stackable,
        rotationY: m.rotation.y,
      });
    });
    list.sort((a, b) => a.number - b.number);
    return list;
  }

  updatePalletNameById(id: string, name: string): void {
    const bundle = this.pallets.get(id);
    if (!bundle) return;
    bundle.preset.name = name;
    bundle.mesh.userData['name'] = name;
    this.pushHistory();
  }

  updatePalletColor(id: string, color: string): void {
    const bundle = this.pallets.get(id);
    if (!bundle) return;
    const normalizedColor = ensureHexColor(color);
    bundle.preset.color = normalizedColor;
    bundle.mesh.userData['color'] = normalizedColor;
    (bundle.mesh.material as THREE.MeshPhongMaterial).color.set(normalizedColor);
    this.emitPalletList();
    this.pushHistory();
  }

  updatePalletDimensionsById(id: string, length: number, width: number, height: number): void {
    const bundle = this.pallets.get(id);
    if (!bundle) return;

    bundle.preset.length = length;
    bundle.preset.width = width;
    bundle.preset.height = height;

    // Build geometry in unrotated local space; mesh.rotation.y orients it visually.
    bundle.mesh.geometry.dispose();
    bundle.mesh.geometry = new THREE.BoxGeometry(width, height, length);

    bundle.edges.geometry.dispose();
    bundle.edges.geometry = new THREE.EdgesGeometry(bundle.mesh.geometry);

    const wasInside = this.isPalletInsideTrailer(bundle.mesh);
    const isRotated = this.isRotated90(bundle.mesh.rotation.y);
    bundle.mesh.userData['width'] = isRotated ? length : width;
    bundle.mesh.userData['length'] = isRotated ? width : length;
    bundle.mesh.userData['height'] = height;

    if (wasInside) {
      this.clampObjectToTrailer(bundle.mesh);
    }
    this.updatePalletVisualState(bundle);
    this.emitPalletList();
    this.pushHistory();
    this.updateProgressBar();
  }

  deletePalletById(id: string): void {
    const bundle = this.pallets.get(id);
    if (!bundle) return;
    this.disposeBundle(bundle);
    this.pallets.delete(id);
    if (this.selectedPalletId === id) {
      this.selectedPalletId = null;
      this.palletSelected.emit(null);
    }
    this.emitPalletList();
    this.pushHistory();
    this.updateProgressBar();
  }

  // ─── INIT & ENVIRONMENT ───────────────────────────────────

  private initThree(): void {
    const canvas = this.rendererCanvas.nativeElement;

    this.scene = new THREE.Scene();
    this.applyThemeColors(this.themeService.theme() === 'dark');

    const aspect = canvas.clientWidth && canvas.clientHeight ? canvas.clientWidth / canvas.clientHeight : 1;

    // Perspective camera (3D mode)
    this.perspCamera = new THREE.PerspectiveCamera(50, aspect, 0.1, 100);
    this.perspCamera.position.set(14, 8, 14);

    // Orthographic camera (2D mode) — frustum updated in configureCameraAndControls
    const frustumH = 10;
    this.orthoCamera = new THREE.OrthographicCamera(
      (-frustumH * aspect) / 2,
      (frustumH * aspect) / 2,
      frustumH / 2,
      -frustumH / 2,
      0.1,
      200
    );
    this.orthoCamera.position.set(0, 50, 0);
    this.orthoCamera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setSize(canvas.clientWidth, canvas.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.65);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.75);
    dirLight.position.set(8, 16, 8);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    this.scene.add(dirLight);

    // Controls matching initial activeMode
    this.orbitControls = new OrbitControls(this.camera, canvas);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.05;

    window.addEventListener('resize', this.boundOnResize);
    canvas.addEventListener('pointerdown', this.boundOnPointerDown);
    canvas.addEventListener('pointermove', this.boundOnPointerMove);
    canvas.addEventListener('pointerup', this.boundOnPointerUp);
  }

  private applyThemeColors(isDark: boolean): void {
    if (!this.scene) return;

    const bgColor = isDark ? '#0b0f19' : '#f0f2f5';
    const gridMajor = isDark ? 0x1e293b : 0x94a3b8;
    const gridMinor = isDark ? 0x111827 : 0xcbd5e1;
    const cabColor = isDark ? 0x475569 : 0x94a3b8;
    const floorColor = isDark ? 0x1a2332 : 0xe2e8f0;
    const trailerColor = isDark ? 0x475569 : 0x94a3b8;

    this.scene.background = new THREE.Color(bgColor);

    if (this.cab?.material) {
      (this.cab.material as THREE.MeshPhongMaterial).color.setHex(cabColor);
    }
    if (this.floorMesh?.material) {
      (this.floorMesh.material as THREE.MeshBasicMaterial).color.setHex(floorColor);
    }
    if (this.trailerBox?.material) {
      (this.trailerBox.material as THREE.MeshPhongMaterial).color.setHex(trailerColor);
    }

    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
      this.disposeMaterial(this.gridHelper.material);
    }

    this.gridHelper = new THREE.GridHelper(30, 30, gridMajor, gridMinor);
    this.gridHelper.position.y = -0.01;
    this.scene.add(this.gridHelper);

    this.updateProgressBar();
  }

  private createTrailerEnvironment(): void {
    const isDark = this.themeService.theme() === 'dark';
    const trailerGeo = new THREE.BoxGeometry(this.trailerW, this.trailerH, this.trailerL);
    const trailerMat = new THREE.MeshPhongMaterial({
      color: isDark ? 0x475569 : 0x94a3b8,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.trailerBox = new THREE.Mesh(trailerGeo, trailerMat);
    this.trailerBox.position.set(0, this.trailerH / 2, 0);
    this.scene.add(this.trailerBox);

    const edges = new THREE.EdgesGeometry(trailerGeo);
    this.trailerOutline = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x3b82f6, linewidth: 2 }));
    this.trailerOutline.position.copy(this.trailerBox.position);
    this.scene.add(this.trailerOutline);

    const floorGeo = new THREE.PlaneGeometry(this.trailerW, this.trailerL);
    const floorMat = new THREE.MeshBasicMaterial({
      color: isDark ? 0x1a2332 : 0xe2e8f0,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
    });
    this.floorMesh = new THREE.Mesh(floorGeo, floorMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.position.set(0, 0.01, 0);
    this.scene.add(this.floorMesh);

    const cabW = 2.0, cabH = 2.4, cabL = 2.0;
    const cabGeo = new THREE.BoxGeometry(cabW, cabH, cabL);
    const cabMat = new THREE.MeshPhongMaterial({ color: isDark ? 0x475569 : 0x94a3b8, flatShading: true });
    this.cab = new THREE.Mesh(cabGeo, cabMat);
    const cabCenterZ = -(this.trailerL / 2 + cabL / 2 + 0.5);
    this.cab.position.set(0, cabH / 2, cabCenterZ);
    this.scene.add(this.cab);

    if (this.activeMode === '3d') {
      this.orbitControls.target.set(0, this.trailerH / 2, 0);
    } else {
      this.orbitControls.target.set(0, 0, 0);
    }
    this.orbitControls.update();
  }

  private applyTrailerPreset(): void {
    if (!this.trailerBox) return;

    if (this.suppressTrailerReset) {
      this.suppressTrailerReset = false;
    } else {
      this.resetLoad();
    }

    const t = this.activeTrailer;
    this.trailerL = t ? t.length : 12.0;
    this.trailerW = t ? t.width : 2.5;
    this.trailerH = t ? t.height : 2.7;

    this.disposeTrailerEnvironment();
    this.createTrailerEnvironment();
    this.updateProgressBar();
    this.handleModeChange();
  }

  private disposeTrailerEnvironment(): void {
    this.disposeObject(this.trailerBox);
    this.disposeObject(this.trailerOutline);
    this.disposeObject(this.cab);
    this.disposeObject(this.floorMesh);
    this.trailerBox = undefined;
    this.trailerOutline = undefined;
    this.cab = undefined;
    this.floorMesh = undefined;
  }

  private disposeBundle(bundle: PalletMeshBundle): void {
    this.scene.remove(bundle.mesh);
    bundle.mesh.geometry.dispose();
    this.disposeMaterial(bundle.mesh.material);
    bundle.edges.geometry.dispose();
    this.disposeMaterial(bundle.edges.material);
  }

  private disposeObject(obj: THREE.Mesh | THREE.LineSegments | undefined): void {
    if (!obj) return;
    this.scene?.remove(obj);
    obj.geometry.dispose();
    this.disposeMaterial(obj.material);
  }

  private disposeMaterial(material: THREE.Material | THREE.Material[]): void {
    if (Array.isArray(material)) {
      material.forEach(m => m.dispose());
    } else {
      material.dispose();
    }
  }

  // ─── MODE ─────────────────────────────────────────────────

  private updateOrthoFrustum(): void {
    const canvas = this.rendererCanvas.nativeElement;
    if (!canvas || canvas.clientWidth === 0 || canvas.clientHeight === 0) return;

    const aspect = canvas.clientWidth / canvas.clientHeight;
    const padW = 5.0;
    const padL = 4.5;
    const viewW = this.trailerW + padW;
    const viewL = this.trailerL + padL;

    let frustumW: number;
    let frustumH: number;
    if (viewL / viewW > aspect) {
      frustumH = viewL;
      frustumW = frustumH * aspect;
    } else {
      frustumW = viewW;
      frustumH = frustumW / aspect;
    }

    this.orthoCamera.left = -frustumW / 2;
    this.orthoCamera.right = frustumW / 2;
    this.orthoCamera.top = frustumH / 2;
    this.orthoCamera.bottom = -frustumH / 2;
    this.orthoCamera.updateProjectionMatrix();
  }

  private handleModeChange(): void {
    this.configureCameraAndControls(true);
  }

  private configureCameraAndControls(recreateControls: boolean): void {
    if (!this.orbitControls) return;
    const canvas = this.rendererCanvas.nativeElement;

    if (recreateControls) {
      this.orbitControls.dispose();
      this.orbitControls = new OrbitControls(this.camera, canvas);
      this.orbitControls.enableDamping = true;
      this.orbitControls.dampingFactor = 0.05;
    }

    if (this.activeMode === '2d') {
      this.orthoCamera.position.set(0, 50, 0);
      this.orthoCamera.lookAt(0, 0, 0);
      this.updateOrthoFrustum();

      this.orbitControls.enableRotate = false;
      this.orbitControls.target.set(0, 0, 0);
      this.orbitControls.update();
    } else {
      this.perspCamera.position.set(14, 8, 14);

      this.orbitControls.maxPolarAngle = Math.PI / 2 - 0.02;
      this.orbitControls.enableRotate = true;
      this.orbitControls.target.set(0, this.trailerH / 2, 0);
      this.orbitControls.update();
    }
  }

  // ─── ANIMATION ────────────────────────────────────────────

  private animate(): void {
    this.animationFrameId = requestAnimationFrame(() => this.animate());
    this.orbitControls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private onWindowResize(): void {
    const canvas = this.rendererCanvas.nativeElement;
    if (!canvas || canvas.clientWidth === 0 || canvas.clientHeight === 0) return;

    const aspect = canvas.clientWidth / canvas.clientHeight;
    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    this.updateOrthoFrustum();
    this.renderer.setSize(canvas.clientWidth, canvas.clientHeight);
  }

  // ─── POINTER EVENTS ───────────────────────────────────────

  private onPointerDown(event: PointerEvent): void {
    const canvas = this.rendererCanvas.nativeElement;
    const rect = canvas.getBoundingClientRect();

    this.mouse.x = ((event.clientX - rect.left) / canvas.clientWidth) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / canvas.clientHeight) * 2 + 1;

    this.pointerDownPos.set(event.clientX, event.clientY);
    this.pointerDownTime = Date.now();

    this.raycaster.setFromCamera(this.mouse, this.camera);

    const meshes = Array.from(this.pallets.values()).map(b => b.mesh);
    const intersects = this.raycaster.intersectObjects(meshes, false);

    if (intersects.length > 0) {
      const clickedMesh = intersects[0].object as THREE.Mesh;
      const id = clickedMesh.userData['id'];
      const bundle = this.pallets.get(id);

      if (bundle) {
        this.selectPalletById(id);

        this.draggedBundle = bundle;
        this.isDragging = true;
        this.isDraggedOutside = !this.isPalletInsideTrailer(clickedMesh);
        this.previousPosition.copy(clickedMesh.position);
        canvas.style.cursor = 'grabbing';

        this.orbitControls.enabled = false;

        this.dragPlane.setFromNormalAndCoplanarPoint(
          new THREE.Vector3(0, 1, 0),
          clickedMesh.position
        );

        const intersection = new THREE.Vector3();
        if (this.raycaster.ray.intersectPlane(this.dragPlane, intersection)) {
          this.dragOffset.copy(clickedMesh.position).sub(intersection);
        }
      }
    }
  }

  private onPointerMove(event: PointerEvent): void {
    const canvas = this.rendererCanvas.nativeElement;
    const rect = canvas.getBoundingClientRect();

    this.mouse.x = ((event.clientX - rect.left) / canvas.clientWidth) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / canvas.clientHeight) * 2 + 1;

    if (!this.isDragging || !this.draggedBundle) {
      this.raycaster.setFromCamera(this.mouse, this.camera);
      const meshes = Array.from(this.pallets.values()).map(b => b.mesh);
      const intersects = this.raycaster.intersectObjects(meshes, false);
      canvas.style.cursor = intersects.length > 0 ? 'pointer' : 'default';

      if (this.selectedPalletId) {
        this.checkEdgeHoverRotate();
      }
      return;
    }

    this.raycaster.setFromCamera(this.mouse, this.camera);

    const intersection = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.dragPlane, intersection)) {
      const mesh = this.draggedBundle.mesh;
      const newPos = intersection.add(this.dragOffset);

      const w = mesh.userData['width'] || 1.0;
      const l = mesh.userData['length'] || 1.2;
      const h = mesh.userData['height'] || 1.6;

      // Clamp raw pointer target only to the outer staging arena
      const rawX = Math.max(-this.STAGE_LIMIT + w / 2, Math.min(this.STAGE_LIMIT - w / 2, newPos.x));
      const rawZ = Math.max(-this.STAGE_LIMIT + l / 2, Math.min(this.STAGE_LIMIT - l / 2, newPos.z));

      const halfWidthLimit = Math.max(0, this.trailerW / 2 - w / 2);
      const halfLengthLimit = Math.max(0, this.trailerL / 2 - l / 2);
      const clampedX = Math.max(-halfWidthLimit, Math.min(halfWidthLimit, rawX));
      const clampedZ = Math.max(-halfLengthLimit, Math.min(halfLengthLimit, rawZ));

      const overX = Math.max(0, Math.abs(rawX) - halfWidthLimit);
      const overZ = Math.max(0, Math.abs(rawZ) - halfLengthLimit);
      const maxOver = Math.max(overX, overZ);

      let targetX = clampedX;
      let targetZ = clampedZ;

      if (!this.isDraggedOutside) {
        if (maxOver >= this.WALL_BREAKAWAY) {
          this.isDraggedOutside = true;
          targetX = rawX;
          targetZ = rawZ;
        }
      } else {
        const centerInside =
          Math.abs(rawX) <= this.trailerW / 2 &&
          Math.abs(rawZ) <= this.trailerL / 2;

        if (centerInside) {
          const savedX = mesh.position.x;
          const savedZ = mesh.position.z;
          mesh.position.x = clampedX;
          mesh.position.z = clampedZ;
          const blocked = this.checkAABBOverlap(mesh);
          mesh.position.x = savedX;
          mesh.position.z = savedZ;

          if (!blocked) {
            this.isDraggedOutside = false;
            targetX = clampedX;
            targetZ = clampedZ;
          } else {
            targetX = rawX;
            targetZ = rawZ;
          }
        } else {
          targetX = rawX;
          targetZ = rawZ;
        }
      }

      if (this.isDraggedOutside) {
        mesh.position.y = h / 2;
      }

      this.resolveDragPosition(mesh, targetX, targetZ);

      if (this.activeMode === '3d' && !this.isDraggedOutside) {
        this.applyDiscrete3DPhysicsStacking(mesh, mesh.position.y);
      } else if (this.isDraggedOutside) {
        mesh.position.y = h / 2;
      }

      this.updatePalletVisualState(this.draggedBundle);
      this.updateProgressBar();
    }

    this.edgeHoverRotate.emit(null);
  }

  private onPointerUp(event: PointerEvent): void {
    const canvas = this.rendererCanvas.nativeElement;
    const dist = Math.hypot(event.clientX - this.pointerDownPos.x, event.clientY - this.pointerDownPos.y);
    const elapsed = Date.now() - this.pointerDownTime;

    if (this.isDragging && this.draggedBundle) {
      const mesh = this.draggedBundle.mesh;

      if (dist < 5 && elapsed < 300) {
        mesh.position.copy(this.previousPosition);
      } else {
        const dragPos = mesh.position.clone();
        this.snapAndResolveCollision(mesh, dragPos);
      }

      this.orbitControls.enabled = true;
      this.isDragging = false;
      this.draggedBundle = null;
      canvas.style.cursor = 'default';

      if (this.selectedPalletId) {
        this.emitRotateButtonForSelected();
      }
      this.pushHistory();
      this.updateProgressBar();
    } else if (dist < 5) {
      this.selectPalletById(null);
      this.edgeHoverRotate.emit(null);
    }
  }

  private resolveDragPosition(mesh: THREE.Mesh, targetX: number, targetZ: number): void {
    const prevX = mesh.position.x;
    const prevZ = mesh.position.z;

    // If the target position is collision-free, accept it immediately (fixes invisible border sticking)
    mesh.position.x = targetX;
    mesh.position.z = targetZ;
    if (!this.checkAABBOverlap(mesh)) {
      return;
    }

    const slideAxis = (axis: 'x' | 'z', from: number, to: number): number => {
      if (to === from) return from;
      mesh.position[axis] = to;
      if (!this.checkAABBOverlap(mesh)) {
        return to;
      }

      const meshId = mesh.userData['id'];
      const sizeKey = axis === 'x' ? 'width' : 'length';
      const otherAxis = axis === 'x' ? 'z' : 'x';
      const otherSizeKey = axis === 'x' ? 'length' : 'width';
      const s1 = mesh.userData[sizeKey] || (axis === 'x' ? 1.0 : 1.2);
      const os1 = mesh.userData[otherSizeKey] || (axis === 'x' ? 1.2 : 1.0);
      const h1 = mesh.userData['height'] || 1.6;
      const dir = to > from ? 1 : -1;

      let contact = to;
      this.pallets.forEach(bundle => {
        if (bundle.mesh.userData['id'] === meshId) return;
        const other = bundle.mesh;
        const s2 = other.userData[sizeKey] || (axis === 'x' ? 1.0 : 1.2);
        const os2 = other.userData[otherSizeKey] || (axis === 'x' ? 1.2 : 1.0);
        const h2 = other.userData['height'] || 1.6;

        const yOverlap = Math.abs(mesh.position.y - other.position.y) < (h1 / 2 + h2 / 2 - this.COLLISION_SKIN);
        const crossOverlap = Math.abs(mesh.position[otherAxis] - other.position[otherAxis]) < (os1 / 2 + os2 / 2 - this.COLLISION_SKIN);
        if (!yOverlap || !crossOverlap) return;

        const minAxisDist = s1 / 2 + s2 / 2;
        const targetDist = Math.abs(to - other.position[axis]);
        if (targetDist < minAxisDist - this.COLLISION_SKIN) {
          const flush = dir > 0 ? other.position[axis] - minAxisDist : other.position[axis] + minAxisDist;
          if (dir > 0 && flush >= from - 0.001 && flush < contact) {
            contact = flush;
          } else if (dir < 0 && flush <= from + 0.001 && flush > contact) {
            contact = flush;
          }
        }
      });

      mesh.position[axis] = contact;
      if (!this.checkAABBOverlap(mesh)) {
        return contact;
      }

      mesh.position[axis] = from;
      return from;
    };

    // Candidate A: slide X then Z
    mesh.position.x = prevX;
    mesh.position.z = prevZ;
    const ax = slideAxis('x', prevX, targetX);
    const az = slideAxis('z', prevZ, targetZ);
    const distA = (ax - targetX) ** 2 + (az - targetZ) ** 2;

    // Candidate B: slide Z then X
    mesh.position.x = prevX;
    mesh.position.z = prevZ;
    const bz = slideAxis('z', prevZ, targetZ);
    const bx = slideAxis('x', prevX, targetX);
    const distB = (bx - targetX) ** 2 + (bz - targetZ) ** 2;

    if (distA <= distB) {
      mesh.position.x = ax;
      mesh.position.z = az;
    } else {
      mesh.position.x = bx;
      mesh.position.z = bz;
    }
  }

  private snapAndResolveCollision(mesh: THREE.Mesh, dragPos: THREE.Vector3): void {
    const snapW = mesh.userData['width'] || 1.0;
    const snapL = mesh.userData['length'] || 1.2;
    const snapH = mesh.userData['height'] || 1.6;
    const meshId = mesh.userData['id'];
    const inside = !this.isDraggedOutside && this.isPalletInsideTrailer(mesh, 0.25);

    const wallX = this.trailerW / 2 - snapW / 2;
    const wallZ = this.trailerL / 2 - snapL / 2;

    let candidateX = mesh.position.x;
    let candidateZ = mesh.position.z;

    let snappedWallX = false;
    let snappedWallZ = false;
    if (inside) {
      if (Math.abs(candidateX - wallX) < 0.1) {
        candidateX = wallX;
        snappedWallX = true;
      } else if (Math.abs(candidateX + wallX) < 0.1) {
        candidateX = -wallX;
        snappedWallX = true;
      }

      if (Math.abs(candidateZ - wallZ) < 0.1) {
        candidateZ = wallZ;
        snappedWallZ = true;
      } else if (Math.abs(candidateZ + wallZ) < 0.1) {
        candidateZ = -wallZ;
        snappedWallZ = true;
      }
    }

    let snappedNeighborX = false;
    let snappedNeighborZ = false;

    this.pallets.forEach(bundle => {
      if (bundle.mesh.userData['id'] === meshId) return;
      const other = bundle.mesh;
      const otherW = other.userData['width'] || 1.0;
      const otherL = other.userData['length'] || 1.2;

      const zClose = Math.abs(candidateZ - other.position.z) < (snapL / 2 + otherL / 2 - 0.02);
      if (zClose && !snappedWallX && !snappedNeighborX) {
        const flushRight = other.position.x + otherW / 2 + snapW / 2;
        const flushLeft = other.position.x - otherW / 2 - snapW / 2;
        if (Math.abs(candidateX - flushRight) < 0.08) {
          candidateX = flushRight;
          snappedNeighborX = true;
        } else if (Math.abs(candidateX - flushLeft) < 0.08) {
          candidateX = flushLeft;
          snappedNeighborX = true;
        }
      }

      const xClose = Math.abs(candidateX - other.position.x) < (snapW / 2 + otherW / 2 - 0.02);
      if (xClose && !snappedWallZ && !snappedNeighborZ) {
        const flushFront = other.position.z + otherL / 2 + snapL / 2;
        const flushBack = other.position.z - otherL / 2 - snapL / 2;
        if (Math.abs(candidateZ - flushFront) < 0.08) {
          candidateZ = flushFront;
          snappedNeighborZ = true;
        } else if (Math.abs(candidateZ - flushBack) < 0.08) {
          candidateZ = flushBack;
          snappedNeighborZ = true;
        }
      }
    });

    if (!snappedWallX && !snappedNeighborX) {
      candidateX = Math.round(candidateX * 10) / 10;
    }
    if (!snappedWallZ && !snappedNeighborZ) {
      candidateZ = Math.round(candidateZ * 10) / 10;
    }

    const clampDrop = () => {
      if (inside) {
        this.clampObjectToTrailer(mesh);
      } else {
        mesh.position.x = Math.max(-this.STAGE_LIMIT + snapW / 2, Math.min(this.STAGE_LIMIT - snapW / 2, mesh.position.x));
        mesh.position.z = Math.max(-this.STAGE_LIMIT + snapL / 2, Math.min(this.STAGE_LIMIT - snapL / 2, mesh.position.z));
        mesh.position.y = snapH / 2;
      }
    };

    const isValidDrop = () => !this.checkAABBOverlap(mesh) && (!inside || !this.isOutOfBounds(mesh));

    mesh.position.x = candidateX;
    mesh.position.z = candidateZ;

    if (this.activeMode === '3d' && inside) {
      this.applyDiscrete3DPhysicsStacking(mesh, mesh.position.y);
    } else if (!inside) {
      mesh.position.y = snapH / 2;
    }

    clampDrop();

    const finishDrop = () => {
      const bundle = this.pallets.get(meshId);
      if (bundle) {
        this.updatePalletVisualState(bundle);
      }
    };

    if (isValidDrop()) {
      finishDrop();
      return;
    }

    const nudgeDeltas = [
      { x: 0, z: 0.05 }, { x: 0, z: -0.05 },
      { x: 0.05, z: 0 }, { x: -0.05, z: 0 },
      { x: 0, z: 0.1 }, { x: 0, z: -0.1 },
      { x: 0.1, z: 0 }, { x: -0.1, z: 0 },
      { x: 0.05, z: 0.05 }, { x: -0.05, z: -0.05 },
    ];

    const postSnapX = mesh.position.x;
    const postSnapZ = mesh.position.z;

    for (const d of nudgeDeltas) {
      mesh.position.x = postSnapX + d.x;
      mesh.position.z = postSnapZ + d.z;
      clampDrop();
      if (isValidDrop()) {
        finishDrop();
        return;
      }
    }

    mesh.position.copy(dragPos);
    clampDrop();
    if (isValidDrop()) {
      finishDrop();
      return;
    }

    mesh.position.copy(this.previousPosition);
    if (this.isPalletInsideTrailer(mesh, 0.25)) {
      this.clampObjectToTrailer(mesh);
    }
    finishDrop();
  }

  // ─── ROTATE BUTTON HELPERS ────────────────────────────────

  private getRotateButtonScreenPos(mesh: THREE.Mesh): { x: number; y: number } {
    const worldPos = new THREE.Vector3();
    mesh.getWorldPosition(worldPos);
    worldPos.y += (mesh.userData['height'] || 1.6) / 2 + 0.3;
    const screenPos = worldPos.clone().project(this.camera);

    const canvas = this.rendererCanvas.nativeElement;
    return {
      x: (screenPos.x * 0.5 + 0.5) * canvas.clientWidth,
      y: (-screenPos.y * 0.5 + 0.5) * canvas.clientHeight,
    };
  }

  private emitRotateButtonForSelected(): void {
    if (!this.selectedPalletId) return;
    const bundle = this.pallets.get(this.selectedPalletId);
    if (!bundle) return;
    this.edgeHoverRotate.emit(this.getRotateButtonScreenPos(bundle.mesh));
  }

  private checkEdgeHoverRotate(): void {
    if (!this.selectedPalletId) {
      this.edgeHoverRotate.emit(null);
      return;
    }

    const bundle = this.pallets.get(this.selectedPalletId);
    if (!bundle) {
      this.edgeHoverRotate.emit(null);
      return;
    }

    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersects = this.raycaster.intersectObject(bundle.mesh, false);
    if (intersects.length > 0) {
      this.edgeHoverRotate.emit(this.getRotateButtonScreenPos(bundle.mesh));
      return;
    }

    this.edgeHoverRotate.emit(null);
  }

  // ─── AABB COLLISION ───────────────────────────────────────

  private checkAABBOverlap(mesh: THREE.Mesh): boolean {
    const meshId = mesh.userData['id'];
    const w1 = mesh.userData['width'] || 1.0;
    const l1 = mesh.userData['length'] || 1.2;
    const h1 = mesh.userData['height'] || 1.6;

    let collides = false;

    this.pallets.forEach(bundle => {
      if (collides || bundle.mesh.userData['id'] === meshId) return;

      const other = bundle.mesh;
      const w2 = other.userData['width'] || 1.0;
      const l2 = other.userData['length'] || 1.2;
      const h2 = other.userData['height'] || 1.6;

      const xOverlap = Math.abs(mesh.position.x - other.position.x) < (w1 / 2 + w2 / 2 - this.COLLISION_SKIN);
      const zOverlap = Math.abs(mesh.position.z - other.position.z) < (l1 / 2 + l2 / 2 - this.COLLISION_SKIN);
      const yOverlap = Math.abs(mesh.position.y - other.position.y) < (h1 / 2 + h2 / 2 - this.COLLISION_SKIN);

      if (xOverlap && zOverlap && yOverlap) {
        collides = true;
      }
    });

    return collides;
  }

  private isPalletInsideTrailer(mesh: THREE.Mesh, tolerance = this.BOUNDS_TOLERANCE): boolean {
    const w = mesh.userData['width'] || 1.0;
    const l = mesh.userData['length'] || 1.2;
    const x = mesh.position.x;
    const z = mesh.position.z;
    const tHW = this.trailerW / 2;
    const tHL = this.trailerL / 2;

    return (
      x - w / 2 >= -tHW - tolerance &&
      x + w / 2 <= tHW + tolerance &&
      z - l / 2 >= -tHL - tolerance &&
      z + l / 2 <= tHL + tolerance
    );
  }

  private updatePalletVisualState(bundle: PalletMeshBundle): void {
    const inside = this.isPalletInsideTrailer(bundle.mesh);
    const selected = bundle.mesh.userData['id'] === this.selectedPalletId;
    (bundle.mesh.material as THREE.MeshPhongMaterial).opacity = inside ? 0.88 : 0.58;
    const edgeColor = selected
      ? this.EDGE_COLOR_SELECTED
      : (inside ? this.EDGE_COLOR_DEFAULT : this.EDGE_COLOR_OUTSIDE);
    (bundle.edges.material as THREE.LineBasicMaterial).color.setHex(edgeColor);
  }

  private isOutOfBounds(mesh: THREE.Mesh): boolean {
    const w = mesh.userData['width'] || 1.0;
    const l = mesh.userData['length'] || 1.2;
    const h = mesh.userData['height'] || 1.6;

    const x = mesh.position.x;
    const y = mesh.position.y;
    const z = mesh.position.z;

    const tHW = this.trailerW / 2;
    const tHL = this.trailerL / 2;

    if (x - w / 2 < -tHW - this.BOUNDS_TOLERANCE || x + w / 2 > tHW + this.BOUNDS_TOLERANCE) return true;
    if (z - l / 2 < -tHL - this.BOUNDS_TOLERANCE || z + l / 2 > tHL + this.BOUNDS_TOLERANCE) return true;
    if (y - h / 2 < 0 - this.BOUNDS_TOLERANCE || y + h / 2 > this.trailerH + this.BOUNDS_TOLERANCE) return true;

    return false;
  }

  private applyDiscrete3DPhysicsStacking(dragged: THREE.Mesh, prevY: number): void {
    const draggedId = dragged.userData['id'];
    const draggedW = dragged.userData['width'] || 1.0;
    const draggedL = dragged.userData['length'] || 1.2;
    const draggedH = dragged.userData['height'] || 1.6;

    let targetY = draggedH / 2;
    let highestStackY = 0;

    this.pallets.forEach(bundle => {
      const other = bundle.mesh;
      if (other.userData['id'] === draggedId) return;

      const otherW = other.userData['width'] || 1.0;
      const otherL = other.userData['length'] || 1.2;
      const otherH = other.userData['height'] || 1.6;

      const xOverlap = Math.abs(dragged.position.x - other.position.x) < (draggedW / 2 + otherW / 2 - this.COLLISION_SKIN);
      const zOverlap = Math.abs(dragged.position.z - other.position.z) < (draggedL / 2 + otherL / 2 - this.COLLISION_SKIN);

      if (xOverlap && zOverlap) {
        if (other.userData['stackable'] === true) {
          const stackY = other.position.y + otherH / 2 + draggedH / 2;
          if (stackY > highestStackY) {
            highestStackY = stackY;
          }
        } else {
          const verticalOverlap = Math.abs(dragged.position.y - other.position.y) < (draggedH / 2 + otherH / 2 - this.COLLISION_SKIN);
          if (verticalOverlap) {
            targetY = draggedH / 2;
          }
        }
      }
    });

    if (highestStackY > 0) {
      targetY = highestStackY;
    }

    dragged.position.y = targetY;

    if (this.checkAABBOverlap(dragged)) {
      dragged.position.y = prevY;
    }
  }

  private clampObjectToTrailer(mesh: THREE.Mesh): void {
    const w = mesh.userData['width'] || 1.0;
    const h = mesh.userData['height'] || 1.6;
    const l = mesh.userData['length'] || 1.2;

    const halfWidthLimit = this.trailerW / 2 - w / 2;
    mesh.position.x = Math.max(-halfWidthLimit, Math.min(halfWidthLimit, mesh.position.x));

    const bottomLimit = h / 2;
    const topLimit = this.trailerH - h / 2;
    mesh.position.y = Math.max(bottomLimit, Math.min(topLimit, mesh.position.y));

    const halfLengthLimit = this.trailerL / 2 - l / 2;
    mesh.position.z = Math.max(-halfLengthLimit, Math.min(halfLengthLimit, mesh.position.z));
  }

  // ─── PACKING HELPERS ──────────────────────────────────────

  private getTrailerDimensions(): TrailerDimensions {
    return {
      length: this.trailerL,
      width: this.trailerW,
      height: this.trailerH,
    };
  }

  private findOptimalSpot(preset: CargoPreset): { x: number; y: number; z: number; rotated: boolean } | null {
    const occupied: OccupiedBox[] = Array.from(this.pallets.values()).map(bundle => {
      const m = bundle.mesh;
      return {
        x: m.position.x,
        y: m.position.y,
        z: m.position.z,
        w: m.userData['width'] || 1.0,
        l: m.userData['length'] || 1.2,
        h: m.userData['height'] || 1.6,
        stackable: m.userData['stackable'] === true,
      };
    });

    const allowStacking = this.packingRegistry.selectedAlgorithm().supportsStacking && this.activeMode === '3d';
    return this.packingRegistry.findSingleSpot(this.getTrailerDimensions(), preset, occupied, allowStacking);
  }

  private applySnapshot(snapshot: LayoutSnapshot): void {
    this.resetLoad();

    for (const p of snapshot.pallets) {
      const explicitNum = p.number;
      const palletNum = typeof explicitNum === 'number' && explicitNum > 0 ? explicitNum : ++this.palletCounter;
      this.palletNumbers.set(p.id, palletNum);
      if (palletNum > this.palletCounter) {
        this.palletCounter = palletNum;
      }

      const normalizedRotY = this.normalizeRotY(p.rotationY);
      const rotated = this.isRotated90(normalizedRotY);
      const bundle = this.buildPalletMesh(p.preset, rotated, ensureHexColor(p.preset.color), p.id);
      bundle.mesh.position.set(p.x, p.y, p.z);
      bundle.mesh.rotation.y = normalizedRotY;

      this.scene.add(bundle.mesh);
      this.pallets.set(p.id, bundle);
      this.updatePalletVisualState(bundle);
    }

    this.emitPalletList();
    this.updateProgressBar();
  }

  private spawnPalletAt(preset: CargoPreset, x: number, y: number, z: number, rotated: boolean): void {
    const id = 'pallet-' + crypto.randomUUID().substring(0, 8);
    const palletNum = ++this.palletCounter;
    this.palletNumbers.set(id, palletNum);
    const spawnColor = preset.color ? ensureHexColor(preset.color) : randomHexColor();

    const bundle = this.buildPalletMesh(preset, rotated, spawnColor, id);
    const mesh = bundle.mesh;
    mesh.position.set(x, y, z);
    mesh.rotation.y = rotated ? Math.PI / 2 : 0;

    this.scene.add(mesh);
    this.pallets.set(id, bundle);
  }

  private updateProgressBar(): void {
    const halfL = this.trailerL / 2;
    let maxCargoZ = -halfL;
    let insideCount = 0;
    this.pallets.forEach(bundle => {
      const m = bundle.mesh;
      if (!this.isPalletInsideTrailer(m)) return;
      insideCount++;
      const l = m.userData['length'] || 1.2;
      const cargoEnd = m.position.z + l / 2;
      if (cargoEnd > maxCargoZ) maxCargoZ = cargoEnd;
    });

    const filledLength = insideCount > 0 ? Math.max(0, maxCargoZ - (-halfL)) : 0;
    this.progressBar.update(this.trailerW, this.trailerL, filledLength, this.themeService.theme() === 'dark');
  }

  private buildPalletMesh(preset: CargoPreset, rotated: boolean, color: string, id: string): PalletMeshBundle {
    const normalizedColor = ensureHexColor(color);
    const geo = new THREE.BoxGeometry(preset.width, preset.height, preset.length);
    const mat = new THREE.MeshPhongMaterial({
      color: new THREE.Color(normalizedColor),
      flatShading: true,
      shininess: 30,
      transparent: true,
      opacity: 0.88,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = {
      id,
      name: preset.name,
      length: rotated ? preset.width : preset.length,
      width: rotated ? preset.length : preset.width,
      height: preset.height,
      stackable: preset.stackable,
      color: normalizedColor,
    };

    const edgesGeo = new THREE.EdgesGeometry(geo);
    const edgesMat = new THREE.LineBasicMaterial({ color: this.EDGE_COLOR_DEFAULT, linewidth: 1 });
    const edges = new THREE.LineSegments(edgesGeo, edgesMat);
    mesh.add(edges);

    return { mesh, edges, preset: { ...preset, color: normalizedColor } };
  }

  private isRotated90(rotY: number): boolean {
    return Math.abs(Math.sin(rotY)) > 0.5;
  }

  private normalizeRotY(rotY: number): number {
    return this.isRotated90(rotY) ? Math.PI / 2 : 0;
  }

  private emitPalletList(): void {
    this.palletListChanged.emit(this.getPalletList());
  }
}
