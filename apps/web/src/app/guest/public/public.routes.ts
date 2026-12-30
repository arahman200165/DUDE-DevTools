import type { Routes } from '@angular/router';
import { GUEST_CONTENT } from '../guest-content';
import { GuestSharePage } from '../guest-share-page';
import { publicContent } from './public-content';
import { PublicLink } from './public-link.service';
import { PublicLinkPage } from './public-link-page';

const TITLE = 'Shared link — DUDE-DevTools';

/** `/s/` and everything under it (32-SS6, Milestone 1065): the shared pages and readers, with a link's content in place of a guest's. */
export const publicRoutes: Routes = [
  {
    path: '',
    providers: [PublicLink, { provide: GUEST_CONTENT, useFactory: publicContent }],
    children: [
      { path: '', pathMatch: 'full', component: PublicLinkPage, title: TITLE },
      {
        path: ':shareId',
        component: PublicLinkPage,
        children: [
          { path: '', component: GuestSharePage, title: TITLE },
          { path: 'items/:itemId', loadComponent: () => import('../guest-item-page').then((m) => m.GuestItemPage), title: TITLE },
          { path: 'items/:itemId/canvas', loadComponent: () => import('../readers/guest-canvas-page').then((m) => m.GuestCanvasPage), title: TITLE },
          { path: 'items/:itemId/pdf/:attachmentId', loadComponent: () => import('../readers/guest-pdf-page').then((m) => m.GuestPdfPage), title: TITLE },
        ],
      },
    ],
  },
];
