import { Component, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PalletListItem } from '../../../models/cargo.models';
import { I18nService } from '../../../services/i18n.service';
import { ensureHexColor } from '../../../utils/color.utils';

@Component({
  selector: 'app-pallet-list-sidebar',
  imports: [FormsModule],
  templateUrl: './pallet-list-sidebar.html',
  styleUrl: './pallet-list-sidebar.css',
})
export class PalletListSidebar {
  readonly i18n = inject(I18nService);

  readonly palletList = input<PalletListItem[]>([]);
  readonly selectedPalletId = input<string | null>(null);
  readonly showMobile = input<boolean>(false);
  readonly isExportingJpg = input<boolean>(false);

  readonly palletSelect = output<string>();
  readonly palletNameChange = output<PalletListItem>();
  readonly palletDimChange = output<PalletListItem>();
  readonly palletColorChange = output<PalletListItem>();
  readonly palletDelete = output<string>();
  readonly exportJpg = output<void>();
  readonly exportJson = output<void>();
  readonly importJson = output<void>();

  toHexColor(color: string): string {
    return ensureHexColor(color);
  }

  onColorInput(item: PalletListItem, color: string): void {
    item.color = ensureHexColor(color);
    this.palletColorChange.emit(item);
  }
}
