import { Routes } from '@angular/router';
import { openLinkGuard } from '../deep-link/open-link.guard';
import { ShellLayout } from '../../shell/layout/shell-layout';
import { Deck } from '../../shell/deck/deck';
import { buildToolRoutes, withLoadFallback } from '../registry/tool-routes';
import { settingsUnsavedChangesGuard } from '../../shell/settings/settings-unsaved-changes';
import { hubSessionGuard } from '../hub/hub-guards';
import { categoryPageGuard, landingRedirectGuard, publicPageGuard } from './landing-redirect.guard';
import { hubRoutes } from './hub.routes';
import { saveSphereAvailableMatch, saveSphereInboxMatch, saveSphereGraphMatch, saveSphereDesktopVaultMatch, saveSphereInboxScreenMatch, saveSphereStructureMatch, saveSphereVaultMatch } from '../savesphere/savesphere-guards';

// The Pipelines, Smart Paste, Workspace, History, Quick Run, Projects, Settings, Browse Tools, Insights and
// SaveSphere routes below are the deliberate exceptions to "never edit this file to wire up a feature"
// (DUDE_PRD.md §21 Phase 21 Items 2, 3, 4, and 5, Phase 24 Item 12, Phase 25 Item 1, the Settings
// shell destination, Phase 30A, Phase 30H, and 32-SS2's exception #15 — see shell/AGENTS.md). Nothing here names a specific tool by id;
// all are parallel, registry-adjacent features, never a 278th tool. The landing route at '' and the Deck at 'app' are exception #16
// (Phase 32-DX, PD-210): '' is the public landing page, which desktop, the Hub web build and an installed PWA skip
// (`landingRedirectGuard`), and the Deck moved from '' to 'app'. The two other public pages of PD-208, '/desktop' and
// '/tools/category/:category', render outside ShellLayout too (the same components the prerender uses), and app hosts skip them. Every lazy destination is wrapped
// in `withLoadFallback` so an uncached chunk offline shows an explanation, not a blank app.

export const routes: Routes = [
  // The landing page renders outside ShellLayout (no sidebar). `pathMatch: 'full'` keeps it to exactly '/'.
  {
    path: '',
    pathMatch: 'full',
    canActivate: [landingRedirectGuard],
    loadComponent: withLoadFallback('LandingPage', () => import('../seo/landing-page').then((m) => m.LandingPage)),
  },
  {
    path: 'desktop',
    canActivate: [publicPageGuard],
    loadComponent: withLoadFallback('DesktopPage', () => import('../seo/desktop-page').then((m) => m.DesktopPage)),
  },
  {
    path: 'tools/category/:category',
    canActivate: [categoryPageGuard],
    loadComponent: withLoadFallback('SeoCategoryPage', () => import('../seo/seo-category-page').then((m) => m.SeoCategoryPage)),
  },
  {
    path: '',
    component: ShellLayout,
    canActivate: [hubSessionGuard],
    children: [
      { path: 'app', component: Deck },
      // web+dudedevtools:// protocol handler target for the installed PWA (Phase 26 Item 9). Guard-only.
      { path: 'open-link', canActivate: [openLinkGuard], children: [] },
      {
        path: 'smart-paste',
        loadComponent: withLoadFallback('SmartPaste', () => import('../../shell/smart-paste/smart-paste').then((m) => m.SmartPaste)),
      },
      {
        path: 'workspace',
        loadComponent: withLoadFallback('WorkspaceShell', () => import('../../shell/workspace/workspace-shell/workspace-shell').then((m) => m.WorkspaceShell)),
      },
      {
        path: 'history',
        loadComponent: withLoadFallback('HistoryPage', () => import('../../shell/history/history-page/history-page').then((m) => m.HistoryPage)),
      },
      {
        path: 'quick-run',
        loadComponent: withLoadFallback('QuickRunList', () => import('../../shell/quick-run/quick-run-list/quick-run-list').then((m) => m.QuickRunList)),
      },
      {
        path: 'projects',
        loadComponent: withLoadFallback('ProjectList', () => import('../../shell/projects/project-list/project-list').then((m) => m.ProjectList)),
      },
      {
        path: 'tools',
        loadComponent: withLoadFallback('BrowseTools', () => import('../../shell/browse-tools/browse-tools').then((m) => m.BrowseTools)),
      },
      {
        path: 'insights',
        loadComponent: withLoadFallback('InsightsPage', () => import('../../shell/insights/insights-page/insights-page').then((m) => m.InsightsPage)),
      },
      // SaveSphere (exception #15) exists only where the SAVESPHERE port is available (Hub web today): elsewhere both routes are absent.
      {
        path: 'savesphere',
        canMatch: [saveSphereAvailableMatch],
        loadComponent: withLoadFallback('SaveSphereList', () => import('../../shell/savesphere/savesphere-list/savesphere-list').then((m) => m.SaveSphereList)),
      },
      // The inbox (Milestone 899) is declared before `savesphere/:itemId` so the id route never swallows it. Hub web and, from Milestone 1022, a desktop with a replica (`saveSphereInboxScreenMatch`, offline).
      {
        path: 'savesphere/inbox',
        canMatch: [saveSphereAvailableMatch, saveSphereInboxScreenMatch],
        loadComponent: withLoadFallback('SaveSphereInbox', () => import('../../shell/savesphere/savesphere-inbox/savesphere-inbox').then((m) => m.SaveSphereInbox)),
      },
      // The Hub's own capture page (Milestone 899 part B; the bookmarklet's and the share target's page) is likewise declared before `savesphere/:itemId`.
      {
        path: 'savesphere/capture',
        canMatch: [saveSphereAvailableMatch, saveSphereInboxMatch],
        loadComponent: withLoadFallback('SaveSphereCapturePage', () => import('../../shell/savesphere/savesphere-capture-page/savesphere-capture-page').then((m) => m.SaveSphereCapturePage)),
      },
      // The Agenda (32-SS5, Milestone 1015, PD-247): lazy, Hub web and a desktop with a replica (`saveSphereStructureMatch`, it needs the tasks port); declared before `savesphere/:itemId`.
      {
        path: 'savesphere/agenda',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereAgendaPage', () => import('../../shell/savesphere/tasks/savesphere-agenda-page/savesphere-agenda-page').then((m) => m.SaveSphereAgendaPage)),
      },
      // Reminders (32-SS5, Milestone 1016, PD-248): lazy, Hub web and a desktop with a replica; declared before `savesphere/:itemId`.
      {
        path: 'savesphere/reminders',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereRemindersPage', () => import('../../shell/savesphere/reminders/savesphere-reminders-page/savesphere-reminders-page').then((m) => m.SaveSphereRemindersPage)),
      },
      // The Review list of resurfaced items (32-SS5, Milestone 1038, PD-160, PD-259): lazy, Hub web and a desktop with a replica; declared before `savesphere/:itemId`. (`savesphere/review` is the flashcard review.)
      {
        path: 'savesphere/resurfaced',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereResurfacedPage', () => import('../../shell/savesphere/resurface/savesphere-resurfaced-page').then((m) => m.SaveSphereResurfacedPage)),
      },
      // Sharing (32-SS6, Milestone 1078, PD-279): guests, shares, links and sessions. Lazy, Hub web and (Milestone 1081) a desktop with a replica, where the owner session is the one on its Device Agent; declared before `savesphere/:itemId`.
      {
        path: 'savesphere/sharing',
        canMatch: [saveSphereInboxScreenMatch],
        loadComponent: withLoadFallback('SaveSphereSharingPage', () => import('../../shell/savesphere/sharing/savesphere-sharing-page').then((m) => m.SaveSphereSharingPage)),
      },
      // The journal (32-SS5, Milestone 1017, PD-249): lazy, Hub web and a desktop with a replica; the bare route opens today's entry. Declared before `savesphere/:itemId`.
      {
        path: 'savesphere/journal',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereJournalPage', () => import('../../shell/savesphere/journal/savesphere-journal-page/savesphere-journal-page').then((m) => m.SaveSphereJournalPage)),
      },
      {
        path: 'savesphere/journal/:period/:date',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereJournalPage', () => import('../../shell/savesphere/journal/savesphere-journal-page/savesphere-journal-page').then((m) => m.SaveSphereJournalPage)),
      },
      // Flashcard review (32-SS5, Milestone 1018, PD-250): lazy, Hub web and a desktop with a replica; the deck picker and a deck's session share one page. Declared before `savesphere/:itemId`.
      {
        path: 'savesphere/review',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereReviewPage', () => import('../../shell/savesphere/review/savesphere-review-page/savesphere-review-page').then((m) => m.SaveSphereReviewPage)),
      },
      {
        path: 'savesphere/review/:deckId',
        canMatch: [saveSphereAvailableMatch, saveSphereStructureMatch],
        loadComponent: withLoadFallback('SaveSphereReviewPage', () => import('../../shell/savesphere/review/savesphere-review-page/savesphere-review-page').then((m) => m.SaveSphereReviewPage)),
      },
      // The graph (32-SS5, Milestone 1020, PD-251): lazy, Hub web and desktop (Milestone 1103); the layout Worker is its own lazy chunk. Declared before `savesphere/:itemId`.
      {
        path: 'savesphere/graph',
        canMatch: [saveSphereAvailableMatch, saveSphereGraphMatch],
        loadComponent: withLoadFallback('SaveSphereGraphPage', () => import('../../shell/savesphere/graph/savesphere-graph-page/savesphere-graph-page').then((m) => m.SaveSphereGraphPage)),
      },
      // AI processing (32-SS5, Milestone 1027): lazy, Hub web only (it needs the owner session); declared before `savesphere/:itemId`.
      {
        path: 'savesphere/processing',
        canMatch: [saveSphereAvailableMatch, saveSphereInboxMatch],
        loadComponent: withLoadFallback('SaveSphereAiProcessingPage', () => import('../../shell/savesphere/ai-processing/savesphere-ai-processing-page').then((m) => m.SaveSphereAiProcessingPage)),
      },
      // AI settings (32-SS5, Milestone 1033): lazy, Hub web only (it needs the owner session); declared before `savesphere/:itemId`.
      {
        path: 'savesphere/ai',
        canMatch: [saveSphereAvailableMatch, saveSphereInboxMatch],
        loadComponent: withLoadFallback('SaveSphereAiSettingsPage', () => import('../../shell/savesphere/ai-settings/savesphere-ai-settings-page').then((m) => m.SaveSphereAiSettingsPage)),
      },
      // Ask SaveSphere, the Copilot (32-SS5, Milestone 1036, PD-258): lazy; declared before `savesphere/:itemId`. It matches wherever SaveSphere exists (not only Hub web) so a desktop sees the page's explanation that the
      // Copilot needs the Hub's owner session instead of a missing route; the page calls nothing without it.
      {
        path: 'savesphere/ask',
        canMatch: [saveSphereAvailableMatch],
        loadComponent: withLoadFallback('SaveSphereAskPage', () => import('../../shell/savesphere/ask/savesphere-ask-page').then((m) => m.SaveSphereAskPage)),
      },
      {
        path: 'savesphere/vault',
        canMatch: [saveSphereAvailableMatch, saveSphereVaultMatch],
        loadComponent: withLoadFallback('SaveSphereVaultPage', () => import('../../shell/savesphere/vault/savesphere-vault-page/savesphere-vault-page').then((m) => m.SaveSphereVaultPage)),
      },
      // The desktop vault (32-SS5, Milestone 1043, PD-261): the same URL, a small lazy page over the main-process session. Only a desktop with the vault bridge matches; Hub web matched the route above.
      {
        path: 'savesphere/vault',
        canMatch: [saveSphereDesktopVaultMatch],
        loadComponent: withLoadFallback('DesktopVaultPage', () => import('../../shell/savesphere/desktop-vault/desktop-vault-page').then((m) => m.DesktopVaultPage)),
      },
      // The PDF viewer (Milestone 977, PD-225): a lazy page under the item. Four segments, so it never competes with `savesphere/:itemId`.
      {
        path: 'savesphere/:itemId/pdf/:attachmentId',
        canMatch: [saveSphereAvailableMatch],
        loadComponent: withLoadFallback('SaveSpherePdfPage', () => import('../../shell/savesphere/savesphere-pdf-page/savesphere-pdf-page').then((m) => m.SaveSpherePdfPage)),
      },
      // The canvas page (Milestone 991, PD-233): a lazy, read-only page under the item. Reached by direct route only until a canvas can be created from a New menu (Milestone 994).
      {
        path: 'savesphere/:itemId/canvas',
        canMatch: [saveSphereAvailableMatch],
        loadComponent: withLoadFallback('SaveSphereCanvasPage', () => import('../../shell/savesphere/canvas/savesphere-canvas-page').then((m) => m.SaveSphereCanvasPage)),
      },
      {
        path: 'savesphere/:itemId',
        canMatch: [saveSphereAvailableMatch],
        loadComponent: withLoadFallback('SaveSphereDetail', () => import('../../shell/savesphere/savesphere-detail/savesphere-detail').then((m) => m.SaveSphereDetail)),
      },
      { path: 'settings', redirectTo: 'settings/general', pathMatch: 'full' },
      {
        path: 'settings/tools/:toolId',
        loadComponent: withLoadFallback('SettingsPage', () => import('../../shell/settings/settings-page/settings-page').then((m) => m.SettingsPage)),
        canDeactivate: [settingsUnsavedChangesGuard],
      },
      {
        path: 'settings/:section',
        loadComponent: withLoadFallback('SettingsPage', () => import('../../shell/settings/settings-page/settings-page').then((m) => m.SettingsPage)),
        canDeactivate: [settingsUnsavedChangesGuard],
      },
      {
        path: 'pipelines',
        loadComponent: withLoadFallback('PipelineList', () => import('../../shell/pipelines/pipeline-list/pipeline-list').then((m) => m.PipelineList)),
      },
      {
        path: 'pipelines/new',
        loadComponent: withLoadFallback('PipelineBuilder', () => import('../../shell/pipelines/pipeline-builder/pipeline-builder').then((m) => m.PipelineBuilder)),
      },
      // The static 'pipelines/scripts...' routes must come before the wildcard 'pipelines/:id'
      // below, or Angular's first-match routing would treat "scripts" as a pipeline id.
      {
        path: 'pipelines/scripts',
        loadComponent: withLoadFallback('ScriptList', () => import('../../shell/pipelines/script-list/script-list').then((m) => m.ScriptList)),
      },
      {
        path: 'pipelines/scripts/new',
        loadComponent: withLoadFallback('ScriptEditor', () => import('../../shell/pipelines/script-editor/script-editor').then((m) => m.ScriptEditor)),
      },
      {
        path: 'pipelines/scripts/:id',
        loadComponent: withLoadFallback('ScriptEditor', () => import('../../shell/pipelines/script-editor/script-editor').then((m) => m.ScriptEditor)),
      },
      {
        path: 'pipelines/:id',
        loadComponent: withLoadFallback('PipelineBuilder', () => import('../../shell/pipelines/pipeline-builder/pipeline-builder').then((m) => m.PipelineBuilder)),
      },
      ...buildToolRoutes(),
    ],
  },
  ...hubRoutes,
  { path: '**', redirectTo: '/' },
];
