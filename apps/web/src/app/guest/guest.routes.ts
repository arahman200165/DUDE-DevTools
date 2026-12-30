import type { Routes } from '@angular/router';
import { GuestSharePage } from './guest-share-page';
import { GuestSharesPage } from './guest-shares-page';

/**
 * Everything lives under `/shared`, the path the Hub answers with this app. The item page and its readers are lazy. The `canvas` and `pdf` routes are placeholders: the second half of
 * Milestone 1064 replaces the two components behind them.
 */
export const guestRoutes: Routes = [
  { path: 'shared', component: GuestSharesPage, title: 'Shared with me — DUDE-DevTools' },
  { path: 'shared/shares/:shareId', component: GuestSharePage, title: 'Shared items — DUDE-DevTools' },
  { path: 'shared/items/:itemId', loadComponent: () => import('./guest-item-page').then((m) => m.GuestItemPage), title: 'Shared item — DUDE-DevTools' },
  { path: 'shared/items/:itemId/canvas', loadComponent: () => import('./readers/guest-canvas-page').then((m) => m.GuestCanvasPage), title: 'Shared canvas — DUDE-DevTools' },
  { path: 'shared/items/:itemId/pdf/:attachmentId', loadComponent: () => import('./readers/guest-pdf-page').then((m) => m.GuestPdfPage), title: 'Shared PDF — DUDE-DevTools' },
  { path: '**', redirectTo: 'shared' },
];
