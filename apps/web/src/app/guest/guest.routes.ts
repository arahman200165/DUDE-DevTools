import type { Routes } from '@angular/router';
import { GuestSharePage } from './guest-share-page';
import { GuestSharesPage } from './guest-shares-page';

/**
 * A guest's pages live under `/shared` and a public link's under `/s`, the paths the Hub answers with this app. The item page and its readers are lazy.
 */
export const guestRoutes: Routes = [
  { path: 'shared', component: GuestSharesPage, title: 'Shared with me — DUDE-DevTools' },
  { path: 'shared/shares/:shareId', component: GuestSharePage, title: 'Shared items — DUDE-DevTools' },
  { path: 'shared/items/:itemId', loadComponent: () => import('./guest-item-page').then((m) => m.GuestItemPage), title: 'Shared item — DUDE-DevTools' },
  { path: 'shared/items/:itemId/canvas', loadComponent: () => import('./readers/guest-canvas-page').then((m) => m.GuestCanvasPage), title: 'Shared canvas — DUDE-DevTools' },
  { path: 'shared/items/:itemId/pdf/:attachmentId', loadComponent: () => import('./readers/guest-pdf-page').then((m) => m.GuestPdfPage), title: 'Shared PDF — DUDE-DevTools' },
  // A public link's page (`/s/`, Milestone 1065): its own lazy chunk, with the same readers over that link's routes.
  { path: 's', loadChildren: () => import('./public/public.routes').then((m) => m.publicRoutes) },
  { path: '**', redirectTo: 'shared' },
];
