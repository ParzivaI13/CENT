import * as THREE from 'three';

interface LabelSpriteState {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  lastText: string;
  lastColor: string;
}

/**
 * Manages the 3D ground-plane progress bar alongside the trailer.
 * Uses scaled unit PlaneGeometry meshes and repaints sprite CanvasTextures
 * only when the formatted length text or theme color changes.
 */
export class ProgressBarController {
  private readonly barWidth = 0.25;
  private readonly barOffsetX = 0.35;
  private readonly labelY = 0.3;

  private group: THREE.Group | null = null;
  private filledMesh: THREE.Mesh | null = null;
  private remainingMesh: THREE.Mesh | null = null;
  private filledLabel: LabelSpriteState | null = null;
  private remainingLabel: LabelSpriteState | null = null;
  private lastRemainingHex: number | null = null;

  init(scene: THREE.Scene, trailerW: number, trailerL: number, isDark: boolean): void {
    this.dispose();

    const group = new THREE.Group();
    group.position.y = 0.02;

    // Unit PlaneGeometry(barWidth, 1) rotated flat onto XZ so scale.y maps to world Z length.
    const filledGeo = new THREE.PlaneGeometry(this.barWidth, 1);
    const filledMat = new THREE.MeshBasicMaterial({
      color: 0x3b82f6,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const filledMesh = new THREE.Mesh(filledGeo, filledMat);
    filledMesh.rotation.x = -Math.PI / 2;
    group.add(filledMesh);

    const cabHex = isDark ? 0x475569 : 0x94a3b8;
    const remGeo = new THREE.PlaneGeometry(this.barWidth, 1);
    const remMat = new THREE.MeshBasicMaterial({
      color: cabHex,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const remainingMesh = new THREE.Mesh(remGeo, remMat);
    remainingMesh.rotation.x = -Math.PI / 2;
    group.add(remainingMesh);

    const filledLabel = this.createLabel('0.0m', '#3b82f6');
    group.add(filledLabel.sprite);

    const remCss = isDark ? '#94a3b8' : '#64748b';
    const remainingLabel = this.createLabel(`${trailerL.toFixed(1)}m`, remCss);
    group.add(remainingLabel.sprite);

    this.group = group;
    this.filledMesh = filledMesh;
    this.remainingMesh = remainingMesh;
    this.filledLabel = filledLabel;
    this.remainingLabel = remainingLabel;
    this.lastRemainingHex = cabHex;

    scene.add(group);
    this.update(trailerW, trailerL, 0, isDark);
  }

  update(trailerW: number, trailerL: number, filledLength: number, isDark: boolean): void {
    if (!this.filledMesh || !this.remainingMesh || !this.filledLabel || !this.remainingLabel) {
      return;
    }

    const halfL = trailerL / 2;
    const barX = trailerW / 2 + this.barOffsetX;
    const clampedFilled = Math.max(0, Math.min(trailerL, filledLength));
    const remainingLength = Math.max(0, trailerL - clampedFilled);

    if (clampedFilled > 0.001) {
      const filledCenterZ = -halfL + clampedFilled / 2;
      this.filledMesh.visible = true;
      this.filledMesh.scale.set(1, clampedFilled, 1);
      this.filledMesh.position.set(barX, 0, filledCenterZ);

      this.filledLabel.sprite.visible = true;
      this.filledLabel.sprite.position.set(barX, this.labelY, filledCenterZ);
      this.updateLabel(this.filledLabel, `${clampedFilled.toFixed(1)}m`, '#3b82f6');
    } else {
      this.filledMesh.visible = false;
      this.filledLabel.sprite.visible = false;
    }

    if (remainingLength > 0.001) {
      const remCenterZ = -halfL + clampedFilled + remainingLength / 2;
      this.remainingMesh.visible = true;
      this.remainingMesh.scale.set(1, remainingLength, 1);
      this.remainingMesh.position.set(barX, 0, remCenterZ);

      this.remainingLabel.sprite.visible = true;
      this.remainingLabel.sprite.position.set(barX, this.labelY, remCenterZ);
      const remCss = isDark ? '#94a3b8' : '#64748b';
      this.updateLabel(this.remainingLabel, `${remainingLength.toFixed(1)}m`, remCss);
    } else {
      this.remainingMesh.visible = false;
      this.remainingLabel.sprite.visible = false;
    }

    const cabHex = isDark ? 0x475569 : 0x94a3b8;
    if (this.lastRemainingHex !== cabHex) {
      (this.remainingMesh.material as THREE.MeshBasicMaterial).color.setHex(cabHex);
      this.lastRemainingHex = cabHex;
    }
  }

  dispose(): void {
    if (this.filledMesh) {
      this.filledMesh.geometry.dispose();
      this.disposeMaterial(this.filledMesh.material);
      this.filledMesh = null;
    }
    if (this.remainingMesh) {
      this.remainingMesh.geometry.dispose();
      this.disposeMaterial(this.remainingMesh.material);
      this.remainingMesh = null;
    }
    if (this.filledLabel) {
      this.disposeLabel(this.filledLabel);
      this.filledLabel = null;
    }
    if (this.remainingLabel) {
      this.disposeLabel(this.remainingLabel);
      this.remainingLabel = null;
    }
    if (this.group) {
      this.group.parent?.remove(this.group);
      this.group = null;
    }
    this.lastRemainingHex = null;
  }

  private createLabel(text: string, color: string): LabelSpriteState {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const texture = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(2.0, 0.5, 1);

    const state: LabelSpriteState = {
      sprite,
      canvas,
      ctx,
      texture,
      lastText: '',
      lastColor: '',
    };
    this.updateLabel(state, text, color);
    return state;
  }

  private updateLabel(state: LabelSpriteState, text: string, color: string): void {
    if (state.lastText === text && state.lastColor === color) {
      return;
    }
    const { ctx, canvas, texture } = state;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = 'bold 64px Inter, Arial, sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
    texture.needsUpdate = true;
    state.lastText = text;
    state.lastColor = color;
  }

  private disposeLabel(state: LabelSpriteState): void {
    state.sprite.geometry.dispose();
    state.texture.dispose();
    this.disposeMaterial(state.sprite.material);
  }

  private disposeMaterial(material: THREE.Material | THREE.Material[]): void {
    if (Array.isArray(material)) {
      material.forEach(m => m.dispose());
    } else {
      material.dispose();
    }
  }
}
