import { Component, OnInit, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CargoPreset, PackingInputItem } from '../../../models/cargo.models';
import { PackingRegistryService } from '../../../packing/packing-registry.service';
import { I18nService } from '../../../services/i18n.service';

@Component({
  selector: 'app-auto-load-modal',
  imports: [FormsModule],
  templateUrl: './auto-load-modal.html',
  styleUrls: ['../dashboard-shared.css', './auto-load-modal.css'],
})
export class AutoLoadModal implements OnInit {
  readonly i18n = inject(I18nService);
  readonly packingRegistry = inject(PackingRegistryService);

  readonly cargoTypes = input<CargoPreset[]>([]);
  readonly result = input<{ placed: number; total: number } | null>(null);

  readonly closed = output<void>();
  readonly solve = output<PackingInputItem[]>();

  autoLoadItems: PackingInputItem[] = [];

  ngOnInit(): void {
    this.autoLoadItems = this.cargoTypes().map(preset => ({ preset, quantity: 0 }));
  }

  incrementQty(item: PackingInputItem): void {
    item.quantity++;
  }

  decrementQty(item: PackingInputItem): void {
    if (item.quantity > 0) {
      item.quantity--;
    }
  }

  getTotalQty(): number {
    return this.autoLoadItems.reduce((sum, i) => sum + i.quantity, 0);
  }

  onAlgorithmChange(algoId: string): void {
    this.packingRegistry.selectAlgorithm(algoId);
  }

  onSolve(): void {
    const items = this.autoLoadItems.filter(i => i.quantity > 0);
    if (items.length === 0) return;
    this.solve.emit(items);
  }

  getResultText(): string {
    const res = this.result();
    if (!res) return '';
    if (res.placed === res.total) {
      return this.i18n.t('dashboard.modal.allPlaced', { placed: res.placed });
    }
    return this.i18n.t('dashboard.modal.partialPlaced', {
      placed: res.placed,
      total: res.total,
      remaining: res.total - res.placed,
    });
  }
}
