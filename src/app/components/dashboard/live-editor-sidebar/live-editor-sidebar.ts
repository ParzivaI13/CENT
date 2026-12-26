import { Component, effect, inject, input, model, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../../services/i18n.service';

export interface CustomPalletRequest {
  name: string;
  length: number;
  width: number;
  height: number;
  stackable: boolean;
}

@Component({
  selector: 'app-live-editor-sidebar',
  imports: [FormsModule],
  templateUrl: './live-editor-sidebar.html',
  styleUrls: ['../dashboard-shared.css', './live-editor-sidebar.css'],
})
export class LiveEditorSidebar {
  readonly i18n = inject(I18nService);

  readonly liveTrailerL = model<number>(12.0);
  readonly liveTrailerW = model<number>(2.5);
  readonly liveTrailerH = model<number>(2.7);
  readonly showMobile = input<boolean>(false);

  readonly trailerEdit = output<void>();
  readonly spawnCustom = output<CustomPalletRequest>();

  customPalletName = '';
  private isCustomPalletNameDirty = false;
  customPalletL = 1.2;
  customPalletW = 1.0;
  customPalletH = 1.6;
  customPalletStackable = false;

  constructor() {
    effect(() => {
      this.i18n.lang();
      if (!this.isCustomPalletNameDirty) {
        this.customPalletName = this.i18n.t('editor.customPalletTitle');
      }
    });
  }

  onTrailerDimChange(): void {
    this.trailerEdit.emit();
  }

  onCustomPalletNameInput(): void {
    this.isCustomPalletNameDirty = true;
  }

  onSpawnCustom(): void {
    this.spawnCustom.emit({
      name: this.customPalletName,
      length: this.customPalletL,
      width: this.customPalletW,
      height: this.customPalletH,
      stackable: this.customPalletStackable,
    });
  }
}
