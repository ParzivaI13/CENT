import { Component, effect, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../../services/i18n.service';

export interface SaveTrailerRequest {
  name: string;
  length: number;
  width: number;
  height: number;
}

export interface SaveCargoRequest {
  name: string;
  length: number;
  width: number;
  height: number;
  stackable: boolean;
}

@Component({
  selector: 'app-preset-modals',
  imports: [FormsModule],
  templateUrl: './preset-modals.html',
  styleUrls: ['../dashboard-shared.css', './preset-modals.css'],
})
export class PresetModals {
  readonly i18n = inject(I18nService);

  readonly showAddTrailer = input<boolean>(false);
  readonly showAddCargo = input<boolean>(false);

  readonly closeTrailer = output<void>();
  readonly closeCargo = output<void>();
  readonly saveTrailer = output<SaveTrailerRequest>();
  readonly saveCargo = output<SaveCargoRequest>();

  trailerName = '';
  newTrailerL = 12.0;
  newTrailerW = 2.5;
  newTrailerH = 2.7;

  cargoName = '';
  newCargoL = 1.2;
  newCargoW = 1.0;
  newCargoH = 1.6;
  cargoStackable = false;

  constructor() {
    effect(() => {
      if (this.showAddTrailer()) {
        this.resetTrailerForm();
      }
    });
    effect(() => {
      if (this.showAddCargo()) {
        this.resetCargoForm();
      }
    });
  }

  onSubmitTrailer(): void {
    this.saveTrailer.emit({
      name: this.trailerName,
      length: this.newTrailerL,
      width: this.newTrailerW,
      height: this.newTrailerH,
    });
  }

  onSubmitCargo(): void {
    this.saveCargo.emit({
      name: this.cargoName,
      length: this.newCargoL,
      width: this.newCargoW,
      height: this.newCargoH,
      stackable: this.cargoStackable,
    });
  }

  private resetTrailerForm(): void {
    this.trailerName = '';
    this.newTrailerL = 12.0;
    this.newTrailerW = 2.5;
    this.newTrailerH = 2.7;
  }

  private resetCargoForm(): void {
    this.cargoName = '';
    this.newCargoL = 1.2;
    this.newCargoW = 1.0;
    this.newCargoH = 1.6;
    this.cargoStackable = false;
  }
}
