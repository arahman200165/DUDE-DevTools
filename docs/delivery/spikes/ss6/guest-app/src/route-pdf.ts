import { Component } from '@angular/core';
import type { Routes } from '@angular/router';
import { SaveSpherePdfReader } from '../../../../../../apps/web/src/app/shell/savesphere/savesphere-pdf-reader/savesphere-pdf-reader';
import { fromBase64, guestProviders } from './seams';
import { PDF_BYTES } from './seed.generated';

@Component({ selector: 'guest-pdf', imports: [SaveSpherePdfReader], template: '<div style="height: 80vh; display: flex; flex-direction: column"><app-savesphere-pdf-reader [bytes]="bytes" fileName="guest.pdf" /></div>' })
class GuestPdfPage {
  protected readonly bytes = fromBase64(PDF_BYTES);
}

export const routes: Routes = [{ path: '', providers: guestProviders, component: GuestPdfPage }];
