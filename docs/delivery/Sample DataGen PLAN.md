# DUDE Sample Data Generator

## 1. Overview

Build an **opt-in, in-app data generator** that populates DUDE with realistic, interconnected dummy data for UI development, manual testing, automated testing, screenshots, and feature demonstrations.

The generator will encompass both the developer workbench and SaveSphere. Every run creates a fresh, disposable environment where you can interact with the actual application without affecting your personal data.

Two execution modes will be available.

| Capability | Quick Simulation | Real Hub |
|---|---|---|
| Windows desktop | Yes | Yes |
| Public web and PWA | Yes | — |
| Hub-served web | Yes | Through desktop |
| Requires installed Hub | No | Yes |
| Editable sample data | Yes | Yes |
| Search and navigation | Simulated locally | Real implementation |
| OCR and extraction | Simulated results | Real processing |
| Desktop-to-web sync | — | Yes |
| Retains edits on refresh | Yes | Yes |
| Discard on session exit | Yes | Yes |

**Quick Simulation will be delivered first**, followed by Real Hub integration.

## Using Sample Data (2026-12-12)

In **Settings → General**, turn on **Enable sample data generator**, open **Sample Data**, choose a scenario and launch a session. Quick Simulation opens in a separate browser tab or Electron window and marks the app with a **Sample** badge. Its menu shows the report and lets you copy the recipe. Load copied JSON from **Load a copied recipe** in Sample Data settings. Refresh retains edits. Restart and exit require a separate confirmation before discarding sample changes.

Quick Simulation uses a tab-scoped launch lease and IndexedDB journal. The renderer installs isolated storage before Angular starts. The journal retains synthetic edits on refresh, explicit discard removes it, and a later startup can remove abandoned journals after their lease expires. Search and editing run locally. The report labels processing fixtures as simulated.

**Real Hub** starts from the Windows desktop app with a compatible installed Hub that includes the Sample Data web build. It starts a separate loopback Hub and Device Agent, then seeds them through typed contracts. **Open linked Hub web window** opens the same temporary environment in an isolated Electron partition. The desktop replica supports editable notes and ink, and the linked web window serves the PDF annotation layer. Device-local history and tool inputs stay in the desktop session. Large Real Hub runs can take several minutes under normal Hub rate limits.

Normal exit stops the temporary processes and removes the ownership-checked directory. If Electron terminates unexpectedly, the inherited lifetime pipes signal the processes to stop. A forced termination can leave the temporary directory for manual inspection. Engine and app limitations appear in the generation report.

**Known limitations**

- Real Hub live acceptance is owed; it needs a Windows machine with a Sample Data-enabled installed Hub.
- At time of writing, Hub-seeded notes do not carry multiple revisions. Revision comparison is a Quick Simulation feature.
- A forced Electron termination can leave the temporary directory on disk for manual inspection.

## 2. User experience

### Access and configuration

Add an **Enable sample data generator** toggle under Settings → General, disabled by default and stored as a device-local preference. Enabling it reveals a new **Sample Data** settings section.

The generator ships in release builds. Its implementation and content load lazily when requested.

The configuration screen will look conceptually like this.

```text
Sample Data
─────────────────────────────────────────────────────────
Execution mode
  ● Quick Simulation       ○ Real Hub

Scenario
  [ Developer Showcase                              ▾ ]

Dataset                                      Estimated
  ☑ Workbench activity          [  120 ]     120 records
  ☑ Projects and workspaces     [    8 ]
  ☑ Pipelines and history       [   35 ]
  ☑ Notes                       [  100 ]
  ☑ Bookmarks and captures      [   40 ]
  ☑ Files and attachments       [   15 ]
  ☑ Ink and annotated PDFs      [    8 ]
  ☑ Processing and review       [   12 ]

Activity period                 [ Last 90 days      ▾ ]
Seed                            [ 20261212 ] [ Randomize ]

─────────────────────────────────────────────────────────
338 records · Estimated storage · Available capabilities

[ Restore defaults ]          [ Launch sample session ]
```

- Provide adjustable quantities, group toggles, activity periods and reproducible seeds.
- Resolve dependencies automatically. Disabling notes also disables examples requiring note attachments.
- Preview estimated record counts, storage and unavailable capabilities before launch.
- Provide generation progress, cancellation and actionable failure messages.
- Keep the interface consistent with DUDE's existing appearance tokens, density settings and accessibility conventions.

### Sample session

Launch a separate tab or window containing the populated application.

A compact **Sample** badge identifies the session without disturbing the normal layout. Its menu provides:

- Current scenario, mode and seed
- Generation report and processing status
- Copy recipe
- Restart with the same dataset
- Generate a different dataset
- Open linked Hub web window, where supported
- Exit and discard

Refresh preserves edits. Restart and exit discard the sample environment after appropriate confirmation. Closing the session initiates cleanup.

The original DUDE workspace remains open and unchanged.

## 3. Scenarios and generated content

### Built-in presets

| Preset | Approximate records | Purpose |
|---|---:|---|
| Empty | 0 | Empty states and onboarding |
| New User | 15 | Sparse layouts and first-use experiences |
| Developer Showcase | 350 | Curated demonstrations and screenshots |
| Everyday Developer | 500 | Realistic daily usage and navigation |
| Power User | 2,000 | Dense layouts, filtering and scrolling |
| Edge Cases | 400 | Unusual content and rendering boundaries |
| Stress Test | 5,000 | Pagination, performance and large collections |

Developer Showcase is the default. Support up to 5,000 primary records per run, with separate media budgets and existing application limits respected.

### Developer Showcase

Create one coherent fictional developer story centered on **a software team preparing a product release**.

For example, a fictional project called *Atlas* connects research, API development, debugging, documentation and release preparation.

| Surface | Example content |
|---|---|
| Projects | Atlas API, Atlas Dashboard, Release Toolkit |
| Workspace | JSON formatter, regex testing and API payload inspection |
| Pipelines | Normalize API response, format release metadata |
| Scratchpad | Deployment checklist and debugging observations |
| History | Previous transformations associated with those workflows |
| SaveSphere | Architecture decisions, incident reports and release notes |
| Inbox | Unprocessed documentation and research captures |
| PDF | Annotated architecture specification |
| Handwriting | Release planning notes and diagrams |
| Search | Related results across the fictional project |

Use meaningful prose, valid code, realistic structured data and consistent names throughout the dataset. Generated content must remain entirely fictional.

### Workbench coverage

Populate the existing data models for:

- Favorites, pinned tools, recent activity and usage frequency
- Home panels, populated charts and custom layouts
- Projects, saved sessions, tabs and split workspaces
- Scratchpads, snippets and workspace templates
- Valid, runnable transformation pipelines
- Restorable history for eligible tools
- Representative tool inputs where existing persistence policies permit them

Use the real tool registry and existing codecs. Keep tool-specific sample definitions outside the shell and core framework.

### SaveSphere coverage

| Group | Generated examples |
|---|---|
| Notes | Rich text, headings, tables, tasks, code blocks and embedded images |
| Organization | Nested collections, tags, pinned items and archives |
| Relationships | Internal links, backlinks and interconnected research |
| Capture | Bookmarks, text captures, inbox items and imported-style content |
| Documents | Valid synthetic PDFs, images and attachments |
| Ink | Handwritten strokes, mixed notes and annotated documents |
| Processing | Extracted text, OCR examples and processing states |
| History | Multiple revisions and meaningful version comparisons |
| Lifecycle | Trashed items, restored items and needs-review examples |

Use actual document, PDF and ink formats supported by the repository. Generate valid files locally without external downloads.

The Edge Cases preset additionally covers long titles, multilingual and right-to-left content, emoji, duplicate names, deeply nested collections, large notes, empty fields, dense relationships and uneven activity distributions.

## 4. Technical architecture

### Shared generation engine

Introduce a portable workspace package named `@dude-devtools/sample-data`, following the repository's existing package boundaries.

```text
                 Sample Data Settings
                          │
                   Validated recipe
                          │
                Shared generation engine
                          │
            Deterministic sample dataset
                   ┌──────┴──────┐
                   │             │
             Simulation       Real Hub
               adapter         adapter
                   │             │
             Session-local    Temporary Hub
                stores        + Device Agent
                   │             │
                   └──────┬──────┘
                          │
                    Actual DUDE UI
```

Define four primary interfaces.

| Interface | Responsibility |
|---|---|
| `SampleRecipe` | Versioned preset, seed, reference date, enabled groups and quantities |
| `SampleDataset` | Generated entities, content, media descriptions and relationships |
| `SampleSession` | Launch, progress, cancellation, restart and disposal |
| `SampleRunReport` | Requested and created counts, timing, warnings, failures and verification results |

Use a deterministic seeded generator, curated content templates and existing portable domain packages. Avoid introducing a large fake-data dependency unless implementation demonstrates a genuine need.

Generate entities in dependency order, validate relationships and materialize them through the selected adapter. Use workers and bounded batches to keep the UI responsive.

Fresh runs use today's date. Copied recipes preserve the original reference date, generator version and seed. Real Hub-managed identifiers and timestamps may differ between replays, while generated content and relationships remain reproducible.

### Quick Simulation

Select the sample environment before normal application bootstrap.

- Install session-specific persistence, history and entity repositories.
- Implement a simulated `SaveSpherePort` and document transport using the existing application contracts.
- Reuse real components, editors, document models, search presentation and navigation.
- Simulate processing results, version history and review states using deterministic fixtures.
- Preserve refresh state through a session-scoped recipe and edit journal, with isolated temporary storage for larger assets.
- Disable normal Hub connections, synchronization, legacy imports, backups and external side effects.

Audit direct browser-storage access so sample writes cannot reach ordinary preferences, IndexedDB databases or user content.

Browser crash and tab-restoration behavior makes immediate physical deletion on close unreliable. Use explicit disposal plus orphaned-session cleanup on subsequent startup, and never automatically reopen an abandoned sample session.

### Real Hub integration

Use the existing Windows Hub installation discovery mechanism. The repository already supports independent Hub data directories, ephemeral ports and isolated desktop profiles.

The Electron main process will:

1. Verify the installed Hub executable, compatible version and web assets.
2. Allocate a fresh application-owned temporary directory.
3. Start a separate loopback-only Hub process with an ephemeral port.
4. Bootstrap a temporary owner using generated credentials.
5. Start an isolated desktop profile and Device Agent.
6. Pair the temporary device and enable the SaveSphere replica.
7. Populate data through existing typed APIs, repositories, upload contracts and document operations.
8. Open the desktop session and optionally a linked Hub web window using an isolated Electron browser session.
9. Monitor processing, synchronization and cleanup.

Both windows share the temporary Hub, allowing edits to be verified across clients.

Use genuine Hub processing for OCR, extraction, indexing and version history where supported. Show unavailable capabilities explicitly when an engine or installed version lacks support.

If the Hub is missing or incompatible, keep Quick Simulation available. Never automatically install, update or reconfigure the owner's Hub.

### Isolation and safety

The following are hard requirements.

- Never populate an existing user profile or production Hub.
- Never directly insert rows into Hub or Device Agent databases from the generator.
- Keep normal credentials, vault contents, personal documents and real activity outside sample sessions.
- Disable external network actions, real filesystem mutations, watched folders, notifications, autostart and background synchronization outside the temporary environment.
- Restrict cleanup to verified generator-owned directories and processes.
- Prevent temporary agents and Hub processes from remaining resident after exit.
- Apply DUDE's destructive-action contract to explicit reset and discard actions.
- Keep simulation-only processing results visibly distinguishable in the run report.

No new public Hub seeding endpoint is planned.

## 5. Implementation roadmap

| Stage | Deliverable | Acceptance criteria |
|---|---|---|
| 1 | Architecture and contracts | Document the SaveSphere scope decision, define recipes, isolation boundaries and generator contracts |
| 2 | Generation engine | Deterministic datasets, presets, validation and connected showcase content |
| 3 | Session infrastructure | Separate launch, isolated persistence, refresh, restart and cleanup |
| 4 | Workbench simulation | Populated Home, projects, activity, workflows, pipelines and history |
| 5 | SaveSphere simulation | Interactive notes, search, inbox, documents, ink and processing examples |
| 6 | Generator UI | Opt-in settings, presets, customization, progress, badge and replay reports |
| **First review** | **Complete Quick Simulation** | **Usable across desktop, public web, PWA and Hub web** |
| 7 | Temporary Hub lifecycle | Installed-runtime discovery, isolated owner, device enrollment and disposal |
| 8 | Real data generation | Validated Hub-backed records, uploads, processing and synchronization |
| 9 | Linked windows | Desktop and Hub web editing the same temporary dataset |
| 10 | Release verification | Automated coverage, performance checks, cleanup recovery and documentation |

The implementation is delivered in a single milestone commit.

## 6. Testing and acceptance

### Automated verification

- Identical recipes reproduce equivalent content and relationships.
- All generated entities pass existing codecs and validation rules.
- Pipelines execute successfully and eligible history entries restore.
- Notes open, edit, search and resolve backlinks correctly.
- Synthetic PDFs render, annotations display and ink documents reopen.
- Real processing examples exercise supported extraction and OCR engines.
- Desktop changes synchronize to the linked Hub web window and vice versa.
- Refresh retains edits. Restart restores the original dataset.
- Cancellation, failed startup, crashes and repeated launches leave no active orphaned services.
- Existing user storage and production Hub data remain unchanged.
- The 5,000-record scenario completes without blocking normal UI interaction.

Reuse the existing Angular, Vitest and Playwright infrastructure, including `npm test`, `npm run lint`, `npm run test:electron`, `npm run test:hub`, `npm run test:e2e`, `npm run test:e2e:sync` and `npm run test:appearance` as applicable.

### Definition of done

A user can opt in, choose Developer Showcase, launch a disposable session, explore a convincingly populated DUDE application, modify the data, reproduce the scenario and exit without affecting their real environment.

The same recipe can subsequently exercise a real temporary Hub and linked desktop/web clients.

### Scope assumptions

- Android, vault generation, real credentials, external integrations and production database seeding are excluded from this release.
- The 5,000-record limit applies to primary generated records. Relationships and derived artifacts have separate bounded budgets.
- The existing in-progress SaveSphere OCR work will be consumed through its completed contracts.
