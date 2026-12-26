import { Component, inject, input, output } from '@angular/core';
import { LayoutSnapshot } from '../../../models/cargo.models';
import { I18nService } from '../../../services/i18n.service';

@Component({
  selector: 'app-history-modal',
  templateUrl: './history-modal.html',
  styleUrls: ['../dashboard-shared.css', './history-modal.css'],
})
export class HistoryModal {
  readonly i18n = inject(I18nService);

  readonly layoutHistory = input<LayoutSnapshot[]>([]);
  readonly closed = output<void>();
  readonly restore = output<LayoutSnapshot>();

  formatDate(timestamp: number): string {
    return new Date(timestamp).toLocaleString();
  }
}
