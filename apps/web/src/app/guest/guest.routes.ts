import type { Routes } from '@angular/router';
import { GuestSharePage } from './guest-share-page';
import { GuestSharesPage } from './guest-shares-page';

/** Everything lives under `/shared`, the path the Hub answers with this app. Readers (Milestone 1064) are lazy routes added beside these. */
export const guestRoutes: Routes = [
  { path: 'shared', component: GuestSharesPage, title: 'Shared with me — DUDE-DevTools' },
  { path: 'shared/shares/:shareId', component: GuestSharePage, title: 'Shared items — DUDE-DevTools' },
  { path: '**', redirectTo: 'shared' },
];
