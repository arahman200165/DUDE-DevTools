import { Component } from '@angular/core';
import type { Routes } from '@angular/router';
import { SaveSphereCanvasViewComponent } from '../../../../../../apps/web/src/app/shell/savesphere/canvas/savesphere-canvas-view';
import { guestProviders } from './seams';

@Component({ selector: 'guest-canvas', imports: [SaveSphereCanvasViewComponent], template: '<div style="height: 80vh; display: flex; flex-direction: column"><app-savesphere-canvas-view itemId="canvas1" [trashed]="true" /></div>' })
class GuestCanvasPage {}

export const routes: Routes = [{ path: '', providers: guestProviders, component: GuestCanvasPage }];
