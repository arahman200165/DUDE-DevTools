import { Injectable, inject } from '@angular/core';
import { PersistenceService } from '../persistence/persistence.service';

@Injectable({ providedIn: 'root' })
export class SampleDataPreference {
  readonly enabled = inject(PersistenceService).signal('__device__', 'sampleDataEnabled', 'local', false, {
    writeDefault: false,
    decode: (value) => typeof value === 'boolean' ? value : null,
  });
}
