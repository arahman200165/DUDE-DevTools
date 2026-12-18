import { Type } from '@angular/core';
import type { HostKind } from '../../core/platform/host-kind';

/**
 * One entry in the Settings sub-nav. Core sections are app-level and hand-listed here (Settings is a
 * shell destination, not a tool — see shell/AGENTS.md); tool-contributed sections come from the
 * registry (`ToolRegistryService.settingsSections()`) and render under a separate "Tools" group.
 * `keywords` feed the page's filter box and should include every setting label in the section.
 */
export interface CoreSettingsSection {
  readonly id: string;
  readonly title: string;
  readonly keywords: readonly string[];
  /** Hosts the section applies to; absent means every host. */
  readonly hosts?: readonly HostKind[];
  readonly load: () => Promise<Type<unknown>>;
}

export const DEFAULT_SETTINGS_SECTION_ID = 'general';

/**
 * `available`: the section works on this host. `desktop-only`: it is listed but dimmed, with an "open in
 * Desktop" explainer (the long-standing treatment of native settings on the web build). `hidden`: it does not
 * exist on this host at all (e.g. Hub administration on the Pages build).
 */
export type SettingsSectionAvailability = 'available' | 'desktop-only' | 'hidden';

export function settingsSectionAvailability(hosts: readonly HostKind[] | undefined, host: HostKind): SettingsSectionAvailability {
  if (hosts === undefined || hosts.includes(host)) return 'available';
  return hosts.length === 1 && hosts[0] === 'desktop' ? 'desktop-only' : 'hidden';
}

export const CORE_SETTINGS_SECTIONS: readonly CoreSettingsSection[] = [
  {
    id: 'general',
    title: 'General',
    keywords: ['reopen tabs on restart', 'startup destination', 'setup wizard', 'onboarding', 'workspace', 'deck', 'enable sample data generator'],
    load: () => import('./sections/general-settings').then((m) => m.GeneralSettings),
  },
  {
    id: 'sample-data',
    title: 'Sample Data',
    keywords: ['sample', 'simulation', 'scenario', 'preset', 'fictional', 'seed', 'temporary hub'],
    load: () => import('./sections/sample-data-settings').then((m) => m.SampleDataSettings),
  },
  {
    id: 'appearance',
    title: 'Appearance',
    keywords: ['appearance', 'theme', 'light mode', 'dark mode', 'system theme', 'color scheme', 'colors', 'density', 'compact', 'comfortable', 'font', 'font size', 'text size', 'monospace', 'ligatures', 'motion', 'reduced motion', 'animation', 'export theme', 'import theme', 'theme file'],
    load: () => import('./sections/appearance-settings').then((m) => m.AppearanceSettings),
  },
  {
    id: 'ai',
    title: 'AI / LLM Provider',
    keywords: ['llm', 'ai', 'openai', 'model', 'api key', 'base url', 'provider', 'secrets', 'regex'],
    hosts: ['desktop'],
    load: () => import('./sections/ai-provider-settings').then((m) => m.AiProviderSettings),
  },
  {
    id: 'hotkeys',
    title: 'Hotkeys',
    keywords: ['hotkey', 'shortcut', 'global', 'clipboard quick-actions', 'smart paste', 'quick launcher', 'keyboard'],
    hosts: ['desktop'],
    load: () => import('./sections/hotkeys-settings').then((m) => m.HotkeysSettings),
  },
  {
    id: 'window',
    title: 'Window & Updates',
    keywords: ['launch on login', 'tray', 'close to tray', 'minimized', 'window size', 'display', 'updates', 'notifications', 'collaborators'],
    hosts: ['desktop'],
    load: () => import('./sections/window-updates-settings').then((m) => m.WindowUpdatesSettings),
  },
  {
    id: 'files',
    title: 'Files',
    keywords: ['file associations', 'default apps', 'open with', 'native recents', 'recent files', 'explorer'],
    hosts: ['desktop'],
    load: () => import('./sections/files-settings').then((m) => m.FilesSettings),
  },
  {
    id: 'home-layout',
    title: 'Home layout',
    keywords: ['home', 'dashboard', 'panels', 'layout', 'arrange', 'customize', 'reorder', 'resize', 'hide', 'notes', 'links', 'shortcuts', 'reset to default'],
    load: () => import('./sections/home-layout-settings').then((m) => m.HomeLayoutSettings),
  },
  {
    id: 'web-companion',
    title: 'Web & Offline',
    keywords: [
      'offline',
      'cache',
      'cache storage',
      'service worker',
      'pwa',
      'runtime',
      'pyodide',
      'wasm',
      'make available offline',
      'repair installation',
      'clear cached runtimes',
      'persistent storage',
      'capability matrix',
      'desktop-only',
      'install app',
      'install',
      'open in desktop',
      'desktop dude installed',
    ],
    load: () => import('./sections/web-companion-settings').then((m) => m.WebCompanionSettings),
  },
  {
    id: 'device',
    title: 'This Device',
    keywords: ['device id', 'device name', 'installation id', 'environment id', 'enrollment', 'store', 'device store', 'outbox', 'recovery', 'quarantine', 'retry', 'reset', 'reset this device', 'clear data', 'schema version', 'backup'],
    load: () => import('./sections/this-device-settings').then((m) => m.ThisDeviceSettings),
  },
  {
    id: 'data',
    title: 'Data & Privacy',
    keywords: ['clear all local data', 'reset', 'privacy', 'storage', 'delete', 'danger', 'export', 'import', 'bundle', 'backup', 'restore'],
    load: () => import('./sections/data-privacy-settings').then((m) => m.DataPrivacySettings),
  },
  {
    id: 'environment',
    title: 'Environment & Hub',
    keywords: ['environment', 'hub', 'enroll', 'pairing', 'pairing code', 'unenroll', 'lan', 'tls', 'certificate'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/environment-settings').then((m) => m.EnvironmentSettings),
  },
  {
    id: 'endpoint',
    title: 'Endpoint & Exposure',
    keywords: ['endpoint', 'exposure', 'public', 'private', 'lan', 'bind', 'port', 'names', 'san', 'certificate', 'tls', 'pin', 'ca', 'root', 'proxy', 'hsts', 'firewall', 'readiness', 'checklist', 'doctor', 'diagnostics', 'clock skew', 'realtime', 'websocket', 'service worker', 'elevated', 'dude-devtools-hub', 'hub'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/endpoint/endpoint-settings').then((m) => m.EndpointSettings),
  },
  {
    id: 'devices',
    title: 'Devices',
    keywords: ['devices', 'device', 'pairing', 'pairing code', 'revoke', 'rename', 'recovery trust', 'hub'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/devices-settings').then((m) => m.DevicesSettings),
  },
  {
    id: 'sync',
    title: 'Sync',
    keywords: ['sync', 'synchronization', 'hub', 'first sync', 'conflicts', 'conflict inbox', 'keep hub', 'keep mine', 'quarantine', 'rejected changes', 'pause', 'sync now', 'categories', 'standalone', 'revoked', 'workspace layout', 'scratchpad', 'usage'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/sync-settings').then((m) => m.SyncSettings),
  },
  {
    id: 'security',
    title: 'Security & Sessions',
    keywords: ['security', 'sessions', 'sign out', 'revoke sessions', 'audit', 'audit log', 'recovery codes', 'password', 'owner', 'hub'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/hub/owner-gated-security').then((m) => m.OwnerGatedSecuritySettings),
  },
  {
    id: 'backup',
    title: 'Backup & Transfer',
    keywords: ['backup', 'restore', 'transfer', 'move hub', 'migrate', 'schedule', 'retention', 'passphrase', 'authority', 'epoch', 'transferred', 'retired', 'reactivate', 're-pair', 'repair', 'recovery', 'elevated', 'dude-devtools-hub', 'hub'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/backup/backup-settings').then((m) => m.BackupSettings),
  },
  {
    id: 'savesphere',
    title: 'SaveSphere',
    keywords: ['savesphere', 'notifications', 'quiet hours', 'pause notifications', 'snooze', 'desktop toast', 'email digest', 'ink', 'handwriting', 'pen', 'stylus', 'draw with finger or mouse', 'default tool', 'default colour', 'pen width', 'highlighter', 'capture', 'capture tokens', 'ingest', 'token', 'api', 'curl', 'bookmarklet', 'extension', 'extension origins', 'browser extension', 'allowlist', 'tasker', 'inbox', 'mail', 'email', 'save@', 'cloudflare', 'email worker', 'sender allowlist', 'gmail', 'google', 'microsoft', 'outlook', 'graph', 'teams', 'imap', 'app password', 'fastmail', 'icloud', 'work device', 'work', 'employer', 'office', 'import', 'export', 'import and export', 'importer', 'evernote', 'onenote', 'whatsapp', 'instagram', 'tiktok', 'mbox', 'eml', 'bookmarks', 'netscape', 'markdown', 'folder', 'import a folder', 'samsung notes', 'dude package', 'migrate', 'download', 'recognition', 'text recognition', 'ocr', 'tesseract', 'handwriting recognition', 'confidence', 'cloud', 're-run recognition'],
    hosts: ['desktop', 'hub-web'],
    load: () => import('./sections/savesphere-settings').then((m) => m.SaveSphereSettings),
  },
];
