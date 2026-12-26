export interface TrailerDimensions {
  length: number;
  width: number;
  height: number;
}

export interface TrailerPreset extends TrailerDimensions {
  id: string;
  name: string;
}

export interface CargoPreset {
  id: string;
  name: string;
  length: number;
  width: number;
  height: number;
  color: string;
  stackable: boolean;
}

export interface LayoutPalletInfo {
  id: string;
  preset: CargoPreset;
  x: number;
  y: number;
  z: number;
  rotationY: number;
  number?: number;
}

export interface LayoutSnapshot {
  id: string;
  timestamp: number;
  pallets: LayoutPalletInfo[];
}

export interface PalletListItem {
  id: string;
  number: number;
  name: string;
  length: number;
  width: number;
  height: number;
  color: string;
  stackable: boolean;
}

export interface PlacedPalletExportData {
  id: string;
  number: number;
  name: string;
  x: number;
  y: number;
  z: number;
  width: number;
  length: number;
  height: number;
  color: string;
  stackable: boolean;
  rotationY: number;
  presetWidth?: number;
  presetLength?: number;
  layer?: number;
}

export interface OccupiedBox {
  x: number;
  y: number;
  z: number;
  w: number;
  l: number;
  h: number;
  stackable: boolean;
}

export interface PackingInputItem {
  preset: CargoPreset;
  quantity: number;
}

export interface PlacedPallet {
  preset: CargoPreset;
  x: number;
  y: number;
  z: number;
  w: number;
  l: number;
  h: number;
  stackable: boolean;
  rotated: boolean;
}

export interface PackingResult {
  placed: PlacedPallet[];
  totalRequested: number;
  usedLength: number;
  algorithmId: string;
}

export interface PackingAlgorithm {
  readonly id: string;
  readonly nameKey: string;
  readonly descriptionKey: string;
  readonly supportsStacking: boolean;
  pack(trailer: TrailerDimensions, items: PackingInputItem[]): PackingResult;
}
