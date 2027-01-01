import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Kotlin and JavaScript source without its comments (not for XML, where a MIME type such as star-slash-star is not a comment).
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
const { applyPrivacy, backupRules, extractionRules, blockedPermissions, allowedPermissions } = createRequire(import.meta.url)('../apps/mobile/plugins/with-android-privacy.cjs');

test('Android manifest disables cleartext and binds both backup exclusion formats', () => {
  const app = applyPrivacy({ $: { 'android:name': '.MainApplication', 'android:allowBackup': 'true' } });
  assert.equal(app.$['android:allowBackup'], 'false');
  assert.equal(app.$['android:usesCleartextTraffic'], 'false');
  assert.equal(app.$['android:fullBackupContent'], '@xml/dude_backup_rules');
  assert.equal(app.$['android:dataExtractionRules'], '@xml/dude_data_extraction_rules');
  assert.equal(app.$['android:name'], '.MainApplication');
});
test('pre-31 backup and Android12 cloud/device transfer exclude every app data domain', () => {
  for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
    const entry = `<exclude domain="${domain}" path="." />`;
    assert.ok(backupRules.includes(entry));
    for (const section of ['cloud-backup', 'device-transfer']) assert.ok(extractionRules.split(`<${section}>`)[1].split(`</${section}>`)[0].includes(entry));
  }
});
test('mobile config blocks storage/media/microphone/overlay permissions and pins compile/target36', () => {
  const config = readFileSync(new URL('../apps/mobile/app.config.ts', import.meta.url), 'utf8');
  for (const permission of ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_AUDIO', 'RECORD_AUDIO', 'SYSTEM_ALERT_WINDOW']) assert.ok(config.includes(`'android.permission.${permission}'`));
  assert.match(config, /compileSdkVersion: 36/);
  assert.match(config, /targetSdkVersion: 36/);
  assert.match(config, /minSdkVersion: 29/);
});
test('privacy plugin strips every blocked permission a library could add and allows only the vetted set', () => {
  const blocked = ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_AUDIO', 'RECORD_AUDIO', 'SYSTEM_ALERT_WINDOW', 'ACCESS_WIFI_STATE'];
  for (const permission of blocked) assert.ok(blockedPermissions.includes(`android.permission.${permission}`), permission);
  // expo-network adds ACCESS_NETWORK_STATE and expo-haptics adds VIBRATE; CAMERA comes from expo-camera and INTERNET from the Hub client; WAKE_LOCK and RECEIVE_BOOT_COMPLETED are the normal
  // permissions the one capture upload job (androidx.work, PD-186, Milestone 903) merges in. FOREGROUND_SERVICE is stripped by with-savesphere-capture.cjs, never allowed.
  assert.deepEqual([...allowedPermissions].sort(), [
    'android.permission.ACCESS_NETWORK_STATE', 'android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS',
    'android.permission.RECEIVE_BOOT_COMPLETED', 'android.permission.SCHEDULE_EXACT_ALARM', 'android.permission.USE_BIOMETRIC', 'android.permission.VIBRATE', 'android.permission.WAKE_LOCK',
  ]);
  // The owner sign-in's biometric prompt (PD-283) is the platform one: no legacy fingerprint permission.
  assert.ok(!allowedPermissions.includes('android.permission.USE_FINGERPRINT'));
  for (const permission of allowedPermissions) assert.ok(!blockedPermissions.includes(permission), permission);
  assert.ok(!allowedPermissions.includes('android.permission.FOREGROUND_SERVICE'));
  // Local reminders (32-SS5, Milestones 1004 and 1040): POST_NOTIFICATIONS and the opt-in SCHEDULE_EXACT_ALARM are the whole delta; USE_EXACT_ALARM is never allowed (Play restricts it to alarm-clock, timer and calendar apps).
  assert.ok(!allowedPermissions.includes('android.permission.USE_EXACT_ALARM'));
});
test('file and photo access use SAF and the Photo Picker: expo-image-picker requests no photo or microphone permission', () => {
  const config = readFileSync(new URL('../apps/mobile/app.config.ts', import.meta.url), 'utf8');
  assert.match(config, /'expo-image-picker', \{ photosPermission: false, microphonePermission: false \}/);
  assert.ok(config.includes("'android.permission.ACCESS_WIFI_STATE'"));
  const pkg = JSON.parse(readFileSync(new URL('../apps/mobile/package.json', import.meta.url), 'utf8'));
  for (const dependency of ['expo-document-picker', 'expo-image-picker', 'expo-file-system', 'expo-sharing', 'expo-network', 'expo-device', 'react-native-svg']) assert.ok(pkg.dependencies[dependency], dependency);
});

// Share-to-DUDE (PD-091): one ACTION_SEND filter on MainActivity, no SEND_MULTIPLE and no permission (the content URI grant is temporary).
const { applyShareIntent, shareMimeTypes } = createRequire(import.meta.url)('../apps/mobile/plugins/with-share-intent.cjs');
const manifestWith = filters => ({ manifest: { application: [{ activity: [{ $: { 'android:name': '.MainActivity' }, 'intent-filter': filters }] }], 'uses-permission': [] } });
const launcherFilter = { action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }], category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }] };

test('share plugin adds exactly one SEND intent filter with the vetted MIME types and no permissions', () => {
  const manifest = applyShareIntent(manifestWith([launcherFilter]));
  const filters = manifest.manifest.application[0].activity[0]['intent-filter'];
  assert.equal(filters.length, 2);
  assert.deepEqual(filters[0], launcherFilter);
  const send = filters[1];
  assert.deepEqual(send.action.map(item => item.$['android:name']), ['android.intent.action.SEND']);
  assert.deepEqual(send.category.map(item => item.$['android:name']), ['android.intent.category.DEFAULT']);
  assert.deepEqual(send.data.map(item => item.$['android:mimeType']), ['text/plain', 'text/*', 'application/json', 'image/*', 'application/x-pem-file', 'application/pkix-cert', 'application/x-x509-ca-cert', 'application/octet-stream']);
  assert.deepEqual(shareMimeTypes, send.data.map(item => item.$['android:mimeType']));
  assert.ok(!JSON.stringify(manifest).includes('SEND_MULTIPLE'));
  assert.deepEqual(manifest.manifest['uses-permission'], []);
  for (const entry of send.data) assert.deepEqual(Object.keys(entry.$), ['android:mimeType']);
});
test('share plugin is idempotent and registered in app.config.ts without touching blocked permissions', () => {
  const once = applyShareIntent(manifestWith([launcherFilter]));
  const twice = applyShareIntent(once);
  assert.equal(twice.manifest.application[0].activity[0]['intent-filter'].length, 2);
  assert.throws(() => applyShareIntent({ manifest: { application: [{ activity: [] }] } }), /MainActivity/);
  const config = readFileSync(new URL('../apps/mobile/app.config.ts', import.meta.url), 'utf8');
  assert.ok(config.includes("'./plugins/with-share-intent.cjs'"));
  const plugin = readFileSync(new URL('../apps/mobile/plugins/with-share-intent.cjs', import.meta.url), 'utf8');
  assert.ok(!/uses-permission|SEND_MULTIPLE|withPermissions/.test(plugin.replace(/\/\*[\s\S]*?\*\//, '')));
});
test('the dude-devtools-share module is a local autolinked Expo module that never logs content or reads file: URIs', () => {
  const root = new URL('../apps/mobile/modules/dude-devtools-share/', import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(new URL('expo-module.config.json', root), 'utf8')).android.modules, ['expo.modules.dudedevtoolsshare.DudeDevToolsShareModule']);
  const kotlin = readFileSync(new URL('android/src/main/java/expo/modules/dudedevtoolsshare/DudeDevToolsShareModule.kt', root), 'utf8');
  assert.ok(!/\bLog\.|println\(|Timber/.test(kotlin));
  assert.ok(kotlin.includes('isAllowedScheme'));
  assert.ok(!readFileSync(new URL('android/src/main/AndroidManifest.xml', root), 'utf8').includes('uses-permission'));
});

// SaveSphere capture intake (32-SS3, Milestones 902 and 903, PD-186): a second, exported share target, a non-exported trampoline, the non-exported widget receiver and the Quick Settings tile, in the
// `dude-devtools-savesphere-capture` module. The permission allowlist is the capture job's (WAKE_LOCK / RECEIVE_BOOT_COMPLETED, merged from androidx.work); this module itself declares no permission.
test('the SaveSphere capture module is a local autolinked module: one exported SEND/SEND_MULTIPLE activity, a non-exported trampoline, no permission, no logging', () => {
  const root = new URL('../apps/mobile/modules/dude-devtools-savesphere-capture/', import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(new URL('expo-module.config.json', root), 'utf8')).android.modules, ['expo.modules.dudedevtoolssavespherecapture.DudeDevToolsSaveSphereCaptureModule']);
  const manifest = readFileSync(new URL('android/src/main/AndroidManifest.xml', root), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!manifest.includes('uses-permission'));
  const activities = manifest.split(/<activity\s/).slice(1);
  assert.equal(activities.length, 2);
  const share = activities.find(item => item.includes('.SaveSphereShareActivity'));
  // The trampoline is self-closing; the receiver and the tile that follow it in the manifest are checked by their own test.
  const launch = activities.find(item => item.includes('.SaveSphereLaunchActivity')).split('/>')[0];
  assert.match(share, /android:exported="true"/);
  assert.match(share, /android:label="@string\/savesphere_share_label"/);
  assert.match(share, /android:excludeFromRecents="true"/);
  assert.match(share, /android:taskAffinity=""/);
  assert.deepEqual([...share.matchAll(/<action android:name="([^"]+)"/g)].map(match => match[1]), ['android.intent.action.SEND', 'android.intent.action.SEND_MULTIPLE']);
  assert.deepEqual([...share.matchAll(/android:mimeType="([^"]+)"/g)].map(match => match[1]), ['*/*']);
  assert.match(launch, /android:exported="false"/);
  assert.match(launch, /android:noHistory="true"/);
  assert.ok(!/<intent-filter/.test(launch), 'the trampoline has no intent filter');
  const strings = readFileSync(new URL('android/src/main/res/values/strings.xml', root), 'utf8');
  assert.ok(strings.includes('>Save to SaveSphere<'));
  const kotlinRoot = fileURLToPath(new URL('android/src/main/java/expo/modules/dudedevtoolssavespherecapture/', root));
  const kotlin = readdirSync(kotlinRoot).filter(name => name.endsWith('.kt'));
  assert.deepEqual(kotlin.sort(), [
    'CaptureFormat.kt', 'CaptureIntake.kt', 'CaptureLaunchLinks.kt', 'DudeDevToolsSaveSphereCaptureModule.kt', 'LaunchRequests.kt', 'SaveSphereLaunchActivity.kt', 'SaveSphereShareActivity.kt',
    'SaveSphereTileService.kt', 'SaveSphereWidgetProvider.kt', 'ShareIntents.kt', 'WaitingCount.kt', 'WaitingLabels.kt',
  ]);
  for (const name of kotlin) {
    const text = readFileSync(path.join(kotlinRoot, name), 'utf8');
    assert.ok(!/\bLog\.|println\(|Timber|printStackTrace/.test(text), `${name} logs`);
    // Network, uploads and credentials belong to the dude-devtools-hub module and the Milestone 903 job, never to the intake, the widget or the tile (the comments may name them).
    assert.ok(!/okhttp|HttpURLConnection|WorkManager|OneTimeWorkRequest|SharedPreferences|startForeground|setForeground|setExpedited/.test(withoutComments(text)), `${name} reaches for the network, a job or storage outside the queue`);
  }
  // Only content: URIs are copied.
  assert.ok(readFileSync(path.join(kotlinRoot, 'ShareIntents.kt'), 'utf8').includes('SCHEME_CONTENT'));
});
test('the two DUDE-DevTools share targets are told apart by label: "DUDE-DevTools tool" on the tool filter, "Save to SaveSphere" on the SaveSphere activity', () => {
  const { SHARE_LABEL } = createRequire(import.meta.url)('../apps/mobile/plugins/with-share-intent.cjs');
  const manifest = applyShareIntent(manifestWith([launcherFilter]));
  const send = manifest.manifest.application[0].activity[0]['intent-filter'][1];
  assert.equal(send.$['android:label'], SHARE_LABEL);
  assert.equal(SHARE_LABEL, '@string/dude_share_tool_label');
  const strings = readFileSync(new URL('../apps/mobile/modules/dude-devtools-share/android/src/main/res/values/strings.xml', import.meta.url), 'utf8');
  assert.ok(strings.includes('<string name="dude_share_tool_label">DUDE-DevTools tool</string>'));
  const launcher = manifest.manifest.application[0].activity[0]['intent-filter'][0];
  assert.deepEqual(launcher, launcherFilter);
});

// Public-CA trust for the tunnel domain (32-SS1, Milestone 840): the release app trusts the platform defaults (system roots, no user-installed CA, cleartext off).
// The emulator acceptance installs a throwaway CA into the USER store, and only the :dude-devtools-hub instrumentation APK (src/androidTest) is configured to trust it.
const mobileRoot = new URL('../apps/mobile/', import.meta.url);
const sourceFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  if (['node_modules', 'build', '.gradle', '.cxx', '.expo', 'dist'].includes(entry.name)) return [];
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? sourceFiles(full) : [full];
});
const mobilePath = file => path.relative(fileURLToPath(mobileRoot), file).split(path.sep).join('/');

test('no release configuration trusts user-installed CAs or sets a network security config', () => {
  const files = sourceFiles(fileURLToPath(mobileRoot)).filter(file => /\.(xml|kt|java|cjs|ts|tsx|json|gradle|properties)$/.test(file)).map(mobilePath);
  assert.ok(files.includes('app.config.ts') && files.includes('plugins/with-android-privacy.cjs'));
  const text = file => readFileSync(new URL(file, mobileRoot), 'utf8');
  // The one place a user store is trusted: the instrumentation APK's own configuration, referenced only by its own manifest.
  const testConfig = 'modules/dude-devtools-hub/android/src/androidTest/res/xml/dude_test_network_security_config.xml';
  const withUserTrust = files.filter(file => /src\s*=\s*["']user["']/.test(text(file)));
  assert.deepEqual(withUserTrust, [testConfig]);
  const referencing = files.filter(file => /networkSecurityConfig|network_security_config/.test(text(file)));
  assert.deepEqual(referencing, ['modules/dude-devtools-hub/android/src/androidTest/AndroidManifest.xml']);
  // The generated app (when prebuild has run) and every module's main source set carry no configuration at all.
  for (const file of files.filter(item => /(^|\/)src\/main\//.test(item) || item.startsWith('android/app/'))) assert.ok(!/networkSecurityConfig|network_security_config|<certificates|src="user"/.test(text(file)), file);
  assert.ok(!/networkSecurityConfig|network_security_config/.test(text('app.config.ts') + text('plugins/with-android-privacy.cjs')));
  assert.ok(text('plugins/with-android-privacy.cjs').includes("'android:usesCleartextTraffic': 'false'"));
});

// SaveSphere widget, Quick Settings tile, the capture manifest policy and the REAL merged release manifest (32-SS3, Milestone 903, PD-186).
const captureModule = new URL('../apps/mobile/modules/dude-devtools-savesphere-capture/android/src/main/', import.meta.url);
const hubModule = new URL('../apps/mobile/modules/dude-devtools-hub/android/src/main/', import.meta.url);
const appPackage = /package: '([^']+)'/.exec(readFileSync(new URL('../apps/mobile/app.config.ts', import.meta.url), 'utf8'))[1];
const captureCode = name => withoutComments(readFileSync(new URL(`java/expo/modules/dudedevtoolssavespherecapture/${name}`, captureModule), 'utf8'));

/** Every `<activity|activity-alias|service|receiver|provider ...>` start tag of a manifest: its name, explicit `exported`, `permission` and `enabled` (comments are ignored). */
function manifestComponents(xml) {
  const clean = xml.replace(/<!--[\s\S]*?-->/g, '');
  return [...clean.matchAll(/<(activity-alias|activity|service|receiver|provider)\b([^>]*)>/g)].map(match => {
    const attribute = key => new RegExp(`android:${key}\\s*=\\s*"([^"]*)"`).exec(match[2])?.[1] ?? null;
    return { kind: match[1], name: attribute('name'), exported: attribute('exported'), permission: attribute('permission'), enabled: attribute('enabled') };
  });
}
const manifestPermissions = xml => [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*android:name="([^"]+)"/g)].map(match => match[1]).sort();

test('the with-savesphere-capture plugin strips FOREGROUND_SERVICE and the WorkManager foreground service, adds no permission, and refuses a wider exported surface', () => {
  const { applySaveSphereCapture, FOREGROUND_SERVICE_PERMISSION, WORK_FOREGROUND_SERVICE, APP_EXPORTED_COMPONENTS } = createRequire(import.meta.url)('../apps/mobile/plugins/with-savesphere-capture.cjs');
  assert.equal(FOREGROUND_SERVICE_PERMISSION, 'android.permission.FOREGROUND_SERVICE');
  assert.equal(WORK_FOREGROUND_SERVICE, 'androidx.work.impl.foreground.SystemForegroundService');
  assert.deepEqual(APP_EXPORTED_COMPONENTS, ['.MainActivity']);
  const generated = () => ({ manifest: { $: {}, 'uses-permission': [{ $: { 'android:name': 'android.permission.CAMERA' } }], application: [{ activity: [{ $: { 'android:name': '.MainActivity', 'android:exported': 'true' } }] }] } });
  const once = applySaveSphereCapture(generated());
  assert.equal(once.manifest.$['xmlns:tools'], 'http://schemas.android.com/tools');
  assert.deepEqual(once.manifest['uses-permission'], [
    { $: { 'android:name': 'android.permission.CAMERA' } },
    { $: { 'android:name': 'android.permission.FOREGROUND_SERVICE', 'tools:node': 'remove' } },
  ]);
  assert.deepEqual(once.manifest.application[0].service, [{ $: { 'android:name': WORK_FOREGROUND_SERVICE, 'tools:node': 'remove' } }]);
  // Idempotent: a second prebuild pass adds nothing and the entries are not duplicated.
  const twice = applySaveSphereCapture(once);
  assert.equal(twice.manifest['uses-permission'].filter(item => item.$['android:name'] === FOREGROUND_SERVICE_PERMISSION).length, 1);
  assert.equal(twice.manifest.application[0].service.length, 1);
  // A component the template exports besides MainActivity fails the prebuild; a component marked for removal does not count.
  const widened = generated();
  widened.manifest.application[0].receiver = [{ $: { 'android:name': 'com.example.Leak', 'android:exported': 'true' } }];
  assert.throws(() => applySaveSphereCapture(widened), /exports receiver com\.example\.Leak/);
  const removed = generated();
  removed.manifest.application[0].service = [{ $: { 'android:name': 'com.example.Gone', 'android:exported': 'true', 'tools:node': 'remove' } }];
  assert.doesNotThrow(() => applySaveSphereCapture(removed));
  assert.throws(() => applySaveSphereCapture({ manifest: { application: [] } }), /<application>/);
  // Registered in app.config.ts, after the share plugin, and the plugin source adds no permission of its own.
  const config = readFileSync(new URL('../apps/mobile/app.config.ts', import.meta.url), 'utf8');
  assert.ok(config.indexOf("'./plugins/with-savesphere-capture.cjs'") > config.indexOf("'./plugins/with-share-intent.cjs'"));
  const { allowedPermissions: allowed } = createRequire(import.meta.url)('../apps/mobile/plugins/with-android-privacy.cjs');
  assert.ok(!allowed.includes(FOREGROUND_SERVICE_PERMISSION));
  const plugin = withoutComments(readFileSync(new URL('../apps/mobile/plugins/with-savesphere-capture.cjs', import.meta.url), 'utf8'));
  assert.ok(!/withPermissions|android\.permission\.(?!FOREGROUND_SERVICE)/.test(plugin.replace(/'android\.permission\.FOREGROUND_SERVICE'/g, '')));
});

test('the module manifests export exactly the share activity and the tile; the widget receiver and the trampoline stay private', () => {
  const manifest = readFileSync(new URL('AndroidManifest.xml', captureModule), 'utf8');
  const byName = new Map(manifestComponents(manifest).map(item => [item.name.split('.').pop(), item]));
  assert.deepEqual([...byName.keys()].sort(), ['SaveSphereLaunchActivity', 'SaveSphereShareActivity', 'SaveSphereTileService', 'SaveSphereWidgetProvider']);
  assert.deepEqual([...byName.values()].filter(item => item.exported === 'true').map(item => item.name.split('.').pop()).sort(), ['SaveSphereShareActivity', 'SaveSphereTileService']);
  assert.equal(byName.get('SaveSphereWidgetProvider').kind, 'receiver');
  assert.equal(byName.get('SaveSphereWidgetProvider').exported, 'false');
  assert.equal(byName.get('SaveSphereLaunchActivity').exported, 'false');
  // The tile: a service only the platform may bind, with exactly the QS_TILE action.
  const tile = /<service\b[\s\S]*?<\/service>/.exec(manifest.replace(/<!--[\s\S]*?-->/g, ''))[0];
  assert.match(tile, /android:permission="android\.permission\.BIND_QUICK_SETTINGS_TILE"/);
  assert.deepEqual([...tile.matchAll(/<action android:name="([^"]+)"/g)].map(match => match[1]), ['android.service.quicksettings.action.QS_TILE']);
  assert.match(tile, /android:label="@string\/savesphere_tile_label"/);
  // The widget: the system update action, the queue-changed action the upload job sends (the string equals the Kotlin constant), and the provider description.
  const receiver = /<receiver\b[\s\S]*?<\/receiver>/.exec(manifest.replace(/<!--[\s\S]*?-->/g, ''))[0];
  const events = readFileSync(new URL('java/expo/modules/dudedevtoolshub/CaptureQueueEvents.kt', hubModule), 'utf8');
  const action = /const val ACTION = "([^"]+)"/.exec(events)[1];
  assert.deepEqual([...receiver.matchAll(/<action android:name="([^"]+)"/g)].map(match => match[1]), ['android.appwidget.action.APPWIDGET_UPDATE', action]);
  assert.match(receiver, /android:name="android\.appwidget\.provider" android:resource="@xml\/savesphere_widget_info"/);
  assert.ok(existsSync(new URL('res/xml/savesphere_widget_info.xml', captureModule)));
  assert.ok(existsSync(new URL('res/layout/savesphere_widget.xml', captureModule)));
  // Every button and the tile need words for a screen reader.
  const layout = readFileSync(new URL('res/layout/savesphere_widget.xml', captureModule), 'utf8');
  for (const id of ['savesphere_note', 'savesphere_link', 'savesphere_photo']) assert.match(layout, new RegExp(`android:id="@\\+id/${id}"[^>]*android:contentDescription="@string/`));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(layout) && !/#[0-9a-fA-F]{3,8}\b/.test(readFileSync(new URL('res/drawable/savesphere_widget_background.xml', captureModule), 'utf8')), 'colours come from resources');
});

test('the widget and the tile open the capture route only through the trampoline, never MainActivity, and read counts only', () => {
  const widget = captureCode('SaveSphereWidgetProvider.kt');
  const tile = captureCode('SaveSphereTileService.kt');
  for (const code of [widget, tile]) {
    assert.ok(code.includes('SaveSphereLaunchActivity::class.java'));
    assert.ok(!/MainActivity|getLaunchIntentForPackage|setPackage|ACTION_VIEW/.test(code), 'only the trampoline starts the app');
    assert.ok(code.includes('PendingIntent.FLAG_IMMUTABLE'));
    assert.ok(!/FLAG_MUTABLE/.test(code));
  }
  // The tile: the API 34+ PendingIntent overload, and the Intent fallback below it.
  assert.match(tile, /Build\.VERSION\.SDK_INT >= 34[\s\S]*startActivityAndCollapse\(PendingIntent\.getActivity/);
  assert.match(tile, /@Suppress\("DEPRECATION"\) startActivityAndCollapse\(intent\)/);
  assert.ok(tile.includes('CaptureLaunchMode.NOTE'));
  // Counts only: the counter lists directory names and checks two files; it never opens a file or parses an envelope.
  const count = captureCode('WaitingCount.kt');
  assert.ok(!/readText|readBytes|FileInputStream|JSONObject|inputStream|bufferedReader/.test(count));
  assert.ok(/ENVELOPE\)\.isFile/.test(count) && /PARTIAL\)\.exists\(\)/.test(count));
  // The module's JavaScript surface is the launch link and a payload-free refresh.
  const module = captureCode('DudeDevToolsSaveSphereCaptureModule.kt');
  assert.deepEqual([...module.matchAll(/Function\("(\w+)"\)/g)].map(match => match[1]), ['takeLaunchRequest', 'refreshWidget']);
});

test('the capture upload job and its helpers never log content, never start a foreground service and signal the widget with a payload-free broadcast', () => {
  const root = fileURLToPath(new URL('java/expo/modules/dudedevtoolshub/', hubModule));
  const files = readdirSync(root).filter(name => name.endsWith('.kt'));
  assert.ok(files.includes('CaptureUploadWorker.kt') && files.includes('CaptureQueueEvents.kt'));
  // The closed set of values a log line may interpolate: counts, flags and class names, never a token, a nonce, a signature, a URL, a path or a name.
  const allowedLogValues = new Set(['error.javaClass.simpleName', 'summary.uploaded', 'summary.failed', 'summary.retrying', 'summary.blocked?.code ?: "none"', 'summary.stopped']);
  for (const name of files) {
    const text = withoutComments(readFileSync(path.join(root, name), 'utf8'));
    assert.ok(!/println\(|Timber|printStackTrace/.test(text), `${name} prints`);
    assert.ok(!/setForeground|setExpedited|ForegroundInfo|startForeground|FOREGROUND_SERVICE|SystemForegroundService/.test(text), `${name} reaches for a foreground service`);
    for (const line of text.split('\n').filter(item => /\bLog\./.test(item))) {
      assert.equal(name, 'CaptureUploadWorker.kt', 'only the worker logs');
      for (const expression of [...line.matchAll(/\$\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/g)].map(match => match[1])) assert.ok(allowedLogValues.has(expression), `${name} logs ${expression}`);
      assert.ok(!/\$[A-Za-z]/.test(line.replace(/\$\{[^}]*\}/g, '')), `${name} interpolates a bare variable in a log line`);
    }
  }
  const events = withoutComments(readFileSync(path.join(root, 'CaptureQueueEvents.kt'), 'utf8'));
  assert.ok(events.includes('.setPackage(packageName)') && !/putExtra|setData|setComponent/.test(events), 'the broadcast is explicit to this app and carries nothing');
  assert.ok(withoutComments(readFileSync(path.join(root, 'CaptureUploadWorker.kt'), 'utf8')).includes('CaptureQueueEvents.notifyChanged(applicationContext)'));
  // The job is a plain one-time job: no setExpedited, and the foreground service component and permission are stripped in the manifest.
  assert.ok(!withoutComments(readFileSync(path.join(root, 'CaptureUploadScheduler.kt'), 'utf8')).includes('setExpedited'));
});

// The Android ink wet layer (32-SS4, Milestone 971, PD-222): `dude-devtools-ink` hosts an androidx.ink InProgressStrokesView over the editor WebView. It is a view and two functions: no permission, no
// activity, service, receiver or provider (the Milestone 963 spike's two exported activities must never come back), no Compose, no network, no file and no log of stroke content.
const inkModule = new URL('../apps/mobile/modules/dude-devtools-ink/android/', import.meta.url);
test('the ink module is a local autolinked module that declares no permission and no component, uses the View API only and never touches the network, files or logs', () => {
  assert.deepEqual(JSON.parse(readFileSync(new URL('../expo-module.config.json', inkModule), 'utf8')).android.modules, ['expo.modules.dudedevtoolsink.DudeDevToolsInkModule']);
  const manifest = readFileSync(new URL('src/main/AndroidManifest.xml', inkModule), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/uses-permission|uses-feature|<application|<intent-filter|<queries/.test(manifest), 'the ink manifest declares nothing');
  assert.deepEqual(manifestComponents(manifest), []);
  const gradle = withoutComments(readFileSync(new URL('build.gradle', inkModule), 'utf8'));
  assert.ok(!/compose/i.test(gradle), 'no Compose artifact or plugin');
  assert.deepEqual([...gradle.matchAll(/implementation '([^']+)'/g)].map(match => match[1]).sort(), [
    'androidx.ink:ink-authoring:1.0.0', 'androidx.ink:ink-brush:1.0.0', 'androidx.ink:ink-geometry:1.0.0', 'androidx.ink:ink-nativeloader:1.0.0', 'androidx.ink:ink-rendering:1.0.0',
    'androidx.ink:ink-strokes:1.0.0', 'androidx.input:input-motionprediction:1.0.0', 'com.google.mlkit:digital-ink-recognition:19.0.0',
  ]);
  const kotlinRoot = fileURLToPath(new URL('src/main/java/expo/modules/dudedevtoolsink/', inkModule));
  const kotlin = readdirSync(kotlinRoot).filter(name => name.endsWith('.kt')).sort();
  assert.deepEqual(kotlin, [
    'CanvasWetMapping.kt', 'DudeDevToolsInkModule.kt', 'DudeInkContainerView.kt', 'HandoffTracker.kt', 'HandwritingService.kt', 'InkContainerRegistry.kt', 'InkGeometry.kt', 'InkStyle.kt', 'LineSegmenter.kt', 'MiniJson.kt', 'MlKitInkBackend.kt', 'RecognitionInput.kt', 'StrokeRecorder.kt', 'TouchRouter.kt',
  ]);
  // No spike hosts: no Activity, Service, BroadcastReceiver or ContentProvider subclass, no Intent, no assets folder.
  assert.ok(!existsSync(new URL('src/main/assets/', inkModule)));
  for (const name of kotlin) {
    const text = withoutComments(readFileSync(path.join(kotlinRoot, name), 'utf8'));
    assert.ok(!/\bLog\.|println\(|Timber|printStackTrace/.test(text), `${name} logs`);
    assert.ok(!/okhttp|HttpURLConnection|java\.net\.|java\.io\.File|FileOutputStream|SharedPreferences|ContentResolver|WebView|evaluateJavascript|addJavascriptInterface/.test(text), `${name} reaches for the network, a file, storage or the WebView`);
    assert.ok(!/:\s*(Activity|AppCompatActivity|Service|BroadcastReceiver|ContentProvider)\b|startActivity|sendBroadcast|\bIntent\b/.test(text), `${name} adds or starts a component`);
    // The routing, geometry, recorder and handoff are plain Kotlin so the JVM tests cover them.
    if (name !== 'DudeInkContainerView.kt' && name !== 'DudeDevToolsInkModule.kt' && name !== 'InkContainerRegistry.kt') assert.ok(!/^import (android|androidx|expo)\./m.test(text), `${name} imports the framework`);
  }
  // The wet stroke is built from StrokeInput at the portable unit length, never from a MotionEvent (PD-222).
  const view = withoutComments(readFileSync(path.join(kotlinRoot, 'DudeInkContainerView.kt'), 'utf8'));
  assert.ok(view.includes('PORTABLE_UNIT_CM') && view.includes('startStroke(input(s)'));
  assert.ok(!/startStroke\(ev|addToStroke\(ev|finishStroke\(ev/.test(view));
  // Canvas mode (Milestone 992 part B): the wet brush is size times zoom from the plain-Kotlin mapping, and the pen-down mapping rides on the stroke.
  assert.ok(view.includes('CanvasWetMapping') && view.includes('CanvasWet.wetBrushSize') && view.includes('sameAs'));
  assert.ok(withoutComments(readFileSync(path.join(kotlinRoot, 'InkGeometry.kt'), 'utf8')).includes('2.54f / 96f'));
});

// FLAG_SECURE for the vault screens (32-SS5, Milestone 1042, PD-261): `dude-devtools-secure-screen` flips one window flag. No permission, no component, no network, file, storage, log or WebView; the owner
// counting is plain Kotlin that the JVM tests cover, and the Android adapter is the only file that imports the framework.
const secureModule = new URL('../apps/mobile/modules/dude-devtools-secure-screen/', import.meta.url);
test('the secure-screen module declares no permission and no component, sets FLAG_SECURE on the activity window only, and has no network, file, storage or log', () => {
  assert.deepEqual(JSON.parse(readFileSync(new URL('expo-module.config.json', secureModule), 'utf8')).android.modules, ['expo.modules.dudedevtoolssecurescreen.DudeDevToolsSecureScreenModule']);
  const manifest = readFileSync(new URL('android/src/main/AndroidManifest.xml', secureModule), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/uses-permission|uses-feature|<application|<intent-filter|<queries/.test(manifest), 'the manifest declares nothing');
  assert.deepEqual(manifestComponents(manifest), []);
  const kotlinRoot = fileURLToPath(new URL('android/src/main/java/expo/modules/dudedevtoolssecurescreen/', secureModule));
  assert.deepEqual(readdirSync(kotlinRoot).sort(), ['ActivityWindow.kt', 'DudeDevToolsSecureScreenModule.kt', 'SecureScreenController.kt', 'SensitiveClipboard.kt']);
  for (const name of readdirSync(kotlinRoot)) {
    const text = withoutComments(readFileSync(path.join(kotlinRoot, name), 'utf8'));
    assert.ok(!/\bLog\.|println\(|Timber|printStackTrace|okhttp|HttpURLConnection|java\.net\.|java\.io\.|SharedPreferences|ContentResolver|WebView|evaluateJavascript|startActivity|sendBroadcast|\bIntent\b/.test(text), `${name} logs, stores, reaches the network or starts a component`);
    // The counting rules are plain Kotlin (the JVM tests); only the adapter and the module touch the framework.
    if (name === 'SecureScreenController.kt') assert.ok(!/^import /m.test(text), 'the controller imports nothing');
  }
  const adapter = withoutComments(readFileSync(path.join(kotlinRoot, 'ActivityWindow.kt'), 'utf8'));
  assert.ok(adapter.includes('FLAG_SECURE') && adapter.includes('window.addFlags') && adapter.includes('window.clearFlags'));
  const module = withoutComments(readFileSync(path.join(kotlinRoot, 'DudeDevToolsSecureScreenModule.kt'), 'utf8'));
  assert.ok(module.includes('Queues.MAIN') && module.includes('OnActivityEntersForeground'), 'the window is touched on the main thread and re-applied when the activity returns');
  // One-time invite and public links (32-SS6, Milestone 1085): copied marked sensitive, written and never read, and the share screen has no other copy path (no selectable text, no plain clipboard).
  const clipboard = withoutComments(readFileSync(path.join(kotlinRoot, 'SensitiveClipboard.kt'), 'utf8'));
  assert.ok(clipboard.includes('EXTRA_IS_SENSITIVE') && clipboard.includes('setPrimaryClip') && !/\.primaryClip\b|getPrimaryClip/.test(clipboard));
  const shareScreen = readFileSync(new URL('../apps/mobile/src/screens/savesphere-share-screen.tsx', import.meta.url), 'utf8');
  assert.ok(shareScreen.includes('copySensitiveText(link)') && !/expo-clipboard|setStringAsync|writeClipboard|selectable/.test(shareScreen));
});

// The Android PDF byte path (32-SS4, Milestone 979, PD-225): `dude-devtools-pdf` wraps the React Native WebView's `WebViewClient` so ONE synthetic URL answers with ranges of ONE private file and every
// other http(s) request gets an empty 403. No permission, no component, no network client, no `file:` or `content:` serving and nothing it reads outside the app's private files directory.
const pdfModule = new URL('../apps/mobile/modules/dude-devtools-pdf/android/', import.meta.url);
test('the PDF module declares no permission and no component, wraps only the WebViewClient, serves one private file by range and refuses every other http(s) request', () => {
  assert.deepEqual(JSON.parse(readFileSync(new URL('../expo-module.config.json', pdfModule), 'utf8')).android.modules, ['expo.modules.dudedevtoolspdf.DudeDevToolsPdfModule']);
  const manifest = readFileSync(new URL('src/main/AndroidManifest.xml', pdfModule), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/uses-permission|uses-feature|<application|<intent-filter|<queries/.test(manifest), 'the PDF manifest declares nothing');
  assert.deepEqual(manifestComponents(manifest), []);
  const gradle = withoutComments(readFileSync(new URL('build.gradle', pdfModule), 'utf8'));
  assert.deepEqual([...gradle.matchAll(/(?:implementation|api) '([^']+)'/g)].map(match => match[1]), [], 'no runtime library beyond the platform and the Expo runtime');
  const kotlinRoot = fileURLToPath(new URL('src/main/java/expo/modules/dudedevtoolspdf/', pdfModule));
  const kotlin = readdirSync(kotlinRoot).filter(name => name.endsWith('.kt')).sort();
  assert.deepEqual(kotlin, ['BlobClient.kt', 'BlobServer.kt', 'BlobUrl.kt', 'DudeDevToolsPdfModule.kt', 'PrivatePath.kt', 'RangeParser.kt']);
  assert.ok(!existsSync(new URL('src/main/assets/', pdfModule)));
  for (const name of kotlin) {
    const text = withoutComments(readFileSync(path.join(kotlinRoot, name), 'utf8'));
    assert.ok(!/\bLog\.|println\(|Timber|printStackTrace/.test(text), `${name} logs`);
    assert.ok(!/okhttp|HttpURLConnection|java\.net\.|URL\(|openConnection|Socket|SharedPreferences|ContentResolver|evaluateJavascript|addJavascriptInterface|loadUrl|loadData|\.settings\b/.test(text), `${name} reaches for the network, storage, a script bridge or the WebView settings`);
    assert.ok(!/:\s*(Activity|AppCompatActivity|Service|BroadcastReceiver|ContentProvider)\b|startActivity|sendBroadcast|\bIntent\b/.test(text), `${name} adds or starts a component`);
    assert.ok(!/FileOutputStream|FileWriter|writeText|writeBytes|\bdelete\(|"rw"|openFileOutput/.test(text), `${name} writes or deletes a file`);
    // The range parser, the path check and the URL matcher are plain Kotlin so the JVM tests cover them.
    if (['RangeParser.kt', 'PrivatePath.kt', 'BlobUrl.kt'].includes(name)) assert.ok(!/^import (android|androidx|expo)\./m.test(text), `${name} imports the framework`);
  }
  // One address, never `file:` or `content:`: the URL is a constant on the `.invalid` TLD, matched exactly (query and fragment aside), and anything else over http(s) is refused 403.
  const url = withoutComments(readFileSync(path.join(kotlinRoot, 'BlobUrl.kt'), 'utf8'));
  assert.ok(url.includes('"https://pdf-blob.invalid"') && url.includes('"$ORIGIN/doc.pdf"'));
  const everything = kotlin.map(name => withoutComments(readFileSync(path.join(kotlinRoot, name), 'utf8'))).join('\n');
  assert.ok(!/["']file:|["']content:/.test(everything), 'it never serves file: or content:');
  const client = withoutComments(readFileSync(path.join(kotlinRoot, 'BlobClient.kt'), 'utf8'));
  assert.ok(client.includes('BlobUrl.isNetwork(request.url.scheme)') && client.includes('server.refuse()'));
  // The wrapper adds only `shouldInterceptRequest`; every other callback forwards to the original client.
  const overridden = [...client.matchAll(/override fun (\w+)\(/g)].map(match => match[1]);
  assert.equal(overridden.filter(name => name === 'shouldInterceptRequest').length, 1);
  for (const name of overridden.filter(name => name !== 'shouldInterceptRequest')) assert.ok(new RegExp(`override fun ${name}\\([^)]*\\)[^=]*= original\\.${name}\\(`).test(client), `${name} forwards to the original client`);
  // The file is checked to be inside the app's private files directory, canonically, before it is served; the WebView is found by the native ID the screen set, never as "some WebView".
  const mod = withoutComments(readFileSync(path.join(kotlinRoot, 'DudeDevToolsPdfModule.kt'), 'utf8'));
  assert.ok(mod.includes('PrivatePath.isInside(context.filesDir, file)') && mod.includes('view.getTag(tagId) == nativeId') && mod.includes('"view_tag_native_id"'));
  assert.ok(!/is WebView\)/.test(mod), 'no search for "any WebView"');
  assert.ok(withoutComments(readFileSync(path.join(kotlinRoot, 'PrivatePath.kt'), 'utf8')).includes('canonicalFile'));
});

// The Android document scanner (32-SS4, Milestone 981, PD-228): `dude-devtools-scanner` wraps the ML Kit document scanner of Google Play services. Its one library is pinned to an exact version in the
// module's build.gradle (this is checked statically, so it holds without a release build); it declares no permission and no component of its own (the one component the library merges is asserted
// against the merged release manifest below); it never reaches the network; it logs nothing; it reads only the scanner's result URIs and writes only below `filesDir/savesphere-scan`.
const scannerModule = new URL('../apps/mobile/modules/dude-devtools-scanner/android/', import.meta.url);
test('the scanner module pins the ML Kit scanner exactly, declares no permission or component, copies results into one private folder with a ceiling and never logs or reaches the network', () => {
  assert.deepEqual(JSON.parse(readFileSync(new URL('../expo-module.config.json', scannerModule), 'utf8')).android.modules, ['expo.modules.dudedevtoolsscanner.DudeDevToolsScannerModule']);
  const manifest = readFileSync(new URL('src/main/AndroidManifest.xml', scannerModule), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/uses-permission|uses-feature|<application|<intent-filter|<queries/.test(manifest), 'the scanner manifest declares nothing (no CAMERA either: the scan runs in Google\'s activity)');
  assert.deepEqual(manifestComponents(manifest), []);
  const gradle = withoutComments(readFileSync(new URL('build.gradle', scannerModule), 'utf8'));
  assert.deepEqual([...gradle.matchAll(/(?:implementation|api) '([^']+)'/g)].map(match => match[1]), ['com.google.android.gms:play-services-mlkit-document-scanner:16.0.0'], 'the one library, at an exact version');
  const kotlinRoot = fileURLToPath(new URL('src/main/java/expo/modules/dudedevtoolsscanner/', scannerModule));
  const kotlin = readdirSync(kotlinRoot).filter(name => name.endsWith('.kt')).sort();
  assert.deepEqual(kotlin, ['DudeDevToolsScannerModule.kt', 'ScanCopier.kt', 'ScanModel.kt']);
  assert.ok(!existsSync(new URL('src/main/assets/', scannerModule)));
  for (const name of kotlin) {
    const text = withoutComments(readFileSync(path.join(kotlinRoot, name), 'utf8'));
    assert.ok(!/\bLog\.|println\(|Timber|printStackTrace/.test(text), `${name} logs`);
    assert.ok(!/okhttp|HttpURLConnection|java\.net\.|URL\(|openConnection|Socket|SharedPreferences|WebView|evaluateJavascript|CAMERA|checkSelfPermission|requestPermissions/.test(text), `${name} reaches for the network, storage, a WebView or the camera`);
    assert.ok(!/:\s*(Activity|AppCompatActivity|Service|BroadcastReceiver|ContentProvider)\b|sendBroadcast|startService/.test(text), `${name} adds a component`);
    // The model and the bounded copy are plain Kotlin so the JVM tests cover them.
    if (name !== 'DudeDevToolsScannerModule.kt') assert.ok(!/^import (android|androidx|expo)\./m.test(text), `${name} imports the framework`);
  }
  const mod = withoutComments(readFileSync(path.join(kotlinRoot, 'DudeDevToolsScannerModule.kt'), 'utf8'));
  assert.ok(mod.includes('setGalleryImportAllowed(false)') && mod.includes('ScanModel.pageLimit(pageLimit)'), 'camera only, page limit clamped');
  assert.ok(mod.includes('ScanCopier.copy(') && mod.includes('ScanModel.copyBudget('), 'results are copied with a ceiling');
  assert.ok(mod.includes('ScanModel.isScanDirectory(context.filesDir, directory)'), 'only a scan directory is ever deleted');
  assert.ok(!/File\(path|File\(uri|[uU]ri\.toString|imageUri\.toString/.test(mod), 'no URI or caller-supplied path becomes a file or part of an answer');
  assert.equal(withoutComments(readFileSync(path.join(kotlinRoot, 'ScanModel.kt'), 'utf8')).includes('const val SCAN_DIRECTORY = "savesphere-scan"'), true);
});

// Local reminder alarms (32-SS5, Milestone 1040, PD-260, PD-263, spike 1004): the `dude-devtools-alarms` module. It declares exactly two permissions (POST_NOTIFICATIONS and the owner's opt-in SCHEDULE_EXACT_ALARM, both in the
// plugin allowlist), three components that are ALL `exported="false"` and state it, a boot receiver on BOOT_COMPLETED only (never LOCKED_BOOT_COMPLETED) and no network, job or foreground-service API.
test('the alarms module declares exactly the two reminder permissions and three non-exported components, boots on BOOT_COMPLETED only, and never reaches the network, a job, a foreground service or USE_EXACT_ALARM', () => {
  const root = new URL('../apps/mobile/modules/dude-devtools-alarms/', import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(new URL('expo-module.config.json', root), 'utf8')).android.modules, ['expo.modules.dudedevtoolsalarms.DudeDevToolsAlarmsModule']);
  const manifest = readFileSync(new URL('android/src/main/AndroidManifest.xml', root), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.deepEqual([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(match => match[1]).sort(), ['android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM']);
  for (const permission of ['android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM']) assert.ok(allowedPermissions.includes(permission), `${permission} is in the plugin allowlist`);
  assert.ok(!/USE_EXACT_ALARM|FOREGROUND_SERVICE|WAKE_LOCK|INTERNET|ACCESS_NETWORK_STATE|LOCKED_BOOT_COMPLETED|directBootAware|Spike|spike/.test(manifest));
  const components = manifestComponents(manifest);
  assert.deepEqual(components.map(item => item.name).sort(), [
    'expo.modules.dudedevtoolsalarms.ReminderAlarmReceiver', 'expo.modules.dudedevtoolsalarms.ReminderBootReceiver', 'expo.modules.dudedevtoolsalarms.ReminderOpenActivity',
  ]);
  for (const item of components) assert.equal(item.exported, 'false', `${item.name} states android:exported="false"`);
  const boot = manifest.split('<receiver').find(item => item.includes('ReminderBootReceiver'));
  assert.deepEqual([...boot.matchAll(/<action android:name="([^"]+)"/g)].map(match => match[1]).sort(), [
    'android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED', 'android.intent.action.BOOT_COMPLETED', 'android.intent.action.MY_PACKAGE_REPLACED', 'android.intent.action.TIMEZONE_CHANGED', 'android.intent.action.TIME_SET',
  ]);
  const opener = manifest.split('<activity').find(item => item.includes('ReminderOpenActivity')).split('/>')[0];
  assert.ok(!/<intent-filter/.test(opener), 'the trampoline has no intent filter');
  assert.match(opener, /android:noHistory="true"/);
  const kotlinRoot = fileURLToPath(new URL('android/src/main/java/expo/modules/dudedevtoolsalarms/', root));
  const kotlin = readdirSync(kotlinRoot).filter(name => name.endsWith('.kt')).sort();
  assert.deepEqual(kotlin, [
    'AlarmScheduler.kt', 'AndroidAlarmPort.kt', 'DudeDevToolsAlarmsModule.kt', 'NotifyDeepLink.kt', 'NotifyPrefs.kt', 'NotifyText.kt', 'OpenRequests.kt', 'PrefsStore.kt', 'QuietHours.kt', 'ReminderAlarmReceiver.kt',
    'ReminderBootReceiver.kt', 'ReminderNotifier.kt', 'ReminderOpenActivity.kt', 'ReminderPlanner.kt', 'ReminderRuntime.kt', 'ReminderState.kt', 'ReminderSweep.kt', 'ReplicaSql.kt', 'SqliteReplicaSource.kt',
  ]);
  for (const name of kotlin) {
    const text = withoutComments(readFileSync(path.join(kotlinRoot, name), 'utf8'));
    assert.ok(!/okhttp|HttpURLConnection|java\.net\.|WorkManager|JobScheduler|startForeground|setAlarmClock|USE_EXACT_ALARM|printStackTrace|Timber/.test(text), `${name} reaches for the network, a job, a foreground service or the alarm clock`);
    // Logging is limited to fixed strings: no interpolation, no concatenation (a log line never carries an id, a count or any content).
    for (const line of text.split('\n').filter(item => /\bLog\./.test(item))) assert.ok(/Log\.[iw]\(TAG, "[^"$]*"\)/.test(line), `${name}: a log line must be a fixed string: ${line.trim()}`);
    // The replica is read, never written.
    assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/.test(text), `${name} writes SQL`);
  }
  assert.ok(withoutComments(readFileSync(path.join(kotlinRoot, 'SqliteReplicaSource.kt'), 'utf8')).includes('OPEN_READONLY'));
  // Exact scheduling is guarded by the SDK check and canScheduleExactAlarms(); inexact setAndAllowWhileIdle is the default call.
  const port = withoutComments(readFileSync(path.join(kotlinRoot, 'AndroidAlarmPort.kt'), 'utf8'));
  assert.ok(port.includes('canScheduleExactAlarms()') && /SDK_INT < 31/.test(port) && port.includes('setAndAllowWhileIdle') && port.includes('setExactAndAllowWhileIdle'));
  // The notification: private, with a public version, default importance, and a link that passes the deep-link rule first.
  const notifier = withoutComments(readFileSync(path.join(kotlinRoot, 'ReminderNotifier.kt'), 'utf8'));
  assert.ok(notifier.includes('VISIBILITY_PRIVATE') && notifier.includes('setPublicVersion') && notifier.includes('IMPORTANCE_DEFAULT') && notifier.includes('NotifyDeepLink.isValid'));
  // The golden tables the JVM tests and the node drift spec share.
  assert.deepEqual(readdirSync(fileURLToPath(new URL('fixtures/', root))).sort(), ['deep-link-golden.json', 'notify-payload-golden.json', 'planner-golden.json']);
});

// The REAL merged release manifest (the artifact of `./gradlew :app:processReleaseManifestForPackage` in apps/mobile/android, after `npm run mobile:prebuild`) is the ground truth for the
// permission allowlist and the exported-component set. It is a build product, so it is read when present and fresh; when it is absent or older than a source it depends on, the test says so
// loudly and skips, unless DUDE_REQUIRE_MERGED_RELEASE_MANIFEST=1 (set it after a release build, as the package pipeline does) which turns "absent or stale" into a failure.
const androidApp = new URL('../apps/mobile/android/app/', import.meta.url);
const mergedManifestPath = process.env.DUDE_MERGED_RELEASE_MANIFEST || fileURLToPath(new URL('build/intermediates/packaged_manifests/release/processReleaseManifestForPackage/AndroidManifest.xml', androidApp));
const manifestSources = () => [
  ...['dude-devtools-alarms', 'dude-devtools-hub', 'dude-devtools-ink', 'dude-devtools-pdf', 'dude-devtools-savesphere-capture', 'dude-devtools-scanner', 'dude-devtools-secure-screen', 'dude-devtools-share'].flatMap(name => [`../apps/mobile/modules/${name}/android/src/main/AndroidManifest.xml`, `../apps/mobile/modules/${name}/android/build.gradle`]),
  ...readdirSync(new URL('../apps/mobile/plugins/', import.meta.url)).filter(name => name.endsWith('.cjs')).map(name => `../apps/mobile/plugins/${name}`),
  '../apps/mobile/app.config.ts', '../apps/mobile/android/app/src/main/AndroidManifest.xml',
].map(file => fileURLToPath(new URL(file, import.meta.url))).filter(existsSync);

const EXPECTED_RELEASE_PERMISSIONS = [
  'android.permission.ACCESS_NETWORK_STATE', 'android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS', 'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.SCHEDULE_EXACT_ALARM', 'android.permission.USE_BIOMETRIC', 'android.permission.VIBRATE', 'android.permission.WAKE_LOCK', `${appPackage}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`,
].sort();
// The six exported components of the merged release manifest (PD-186): the app's launcher, the SaveSphere share activity, the Quick Settings tile, WorkManager's system-only job service and the
// two receivers guarded by the DUMP permission (shell and system only). The widget receiver, the trampoline and every provider are not exported.
const EXPECTED_RELEASE_EXPORTED = [
  `${appPackage}.MainActivity`, 'androidx.profileinstaller.ProfileInstallReceiver', 'androidx.work.impl.background.systemjob.SystemJobService', 'androidx.work.impl.diagnostics.DiagnosticsReceiver',
  'expo.modules.dudedevtoolssavespherecapture.SaveSphereShareActivity', 'expo.modules.dudedevtoolssavespherecapture.SaveSphereTileService',
].sort();

test('the merged RELEASE manifest requests exactly the vetted permissions and exports exactly the six PD-186 components', t => {
  const present = existsSync(mergedManifestPath);
  const stale = present && statSync(mergedManifestPath).mtimeMs < Math.max(...manifestSources().map(file => statSync(file).mtimeMs));
  if (!present || stale) {
    const why = present ? 'older than a manifest source, plugin or module build file (re-run `npm run mobile:prebuild` and `./gradlew :app:processReleaseManifestForPackage`)' : 'absent (run `npm run mobile:prebuild` and `./gradlew :app:processReleaseManifestForPackage` in apps/mobile/android)';
    console.warn(`mobile-native-privacy: the merged release manifest is ${why}: ${mergedManifestPath}`);
    assert.ok(process.env.DUDE_REQUIRE_MERGED_RELEASE_MANIFEST !== '1', `the merged release manifest is ${why}`);
    t.skip(`merged release manifest ${present ? 'stale' : 'absent'}`);
    return;
  }
  const xml = readFileSync(mergedManifestPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.deepEqual(manifestPermissions(xml), EXPECTED_RELEASE_PERMISSIONS);
  const components = manifestComponents(xml);
  // Targeting API 36, every component states `exported` explicitly.
  for (const item of components) assert.ok(item.exported === 'true' || item.exported === 'false', `${item.name} has no explicit android:exported`);
  const exported = components.filter(item => item.exported === 'true');
  assert.deepEqual(exported.map(item => item.name).sort(), EXPECTED_RELEASE_EXPORTED);
  // The two DUMP-guarded receivers and the job service are not reachable by another app; the tile is bindable by the platform only.
  const find = name => components.find(item => item.name === name);
  assert.equal(find('androidx.work.impl.diagnostics.DiagnosticsReceiver').permission, 'android.permission.DUMP');
  assert.equal(find('androidx.profileinstaller.ProfileInstallReceiver').permission, 'android.permission.DUMP');
  assert.equal(find('androidx.work.impl.background.systemjob.SystemJobService').permission, 'android.permission.BIND_JOB_SERVICE');
  assert.equal(find('expo.modules.dudedevtoolssavespherecapture.SaveSphereTileService').permission, 'android.permission.BIND_QUICK_SETTINGS_TILE');
  assert.equal(find('expo.modules.dudedevtoolssavespherecapture.SaveSphereWidgetProvider').exported, 'false');
  assert.equal(find('expo.modules.dudedevtoolssavespherecapture.SaveSphereLaunchActivity').exported, 'false');
  // RECORDED SECURITY DECISION (32-SS5, Milestones 1004 and 1040, PD-260): the local reminder alarms add three components and none is exported (the system's own boot, clock and permission broadcasts still reach the receiver),
  // so the six exported components are unchanged. No USE_EXACT_ALARM, no foreground service, no new WAKE_LOCK.
  for (const name of ['ReminderAlarmReceiver', 'ReminderBootReceiver', 'ReminderOpenActivity']) assert.equal(find(`expo.modules.dudedevtoolsalarms.${name}`).exported, 'false', name);
  assert.ok(!xml.includes('USE_EXACT_ALARM"'), 'USE_EXACT_ALARM is never declared');
  // RECORDED SECURITY DECISION (32-SS4, Milestone 981, PD-228): the ML Kit document scanner library merges exactly ONE component, Google's own scanner activity (portrait, full-screen). It is NOT exported
  // (only this app can start it), and it is the only document-scanner component: the exact component allowlist gained it and nothing else (the other com.google components come from expo-camera's barcode scanner and Play services, as before). The permission allowlist and the six exported components are unchanged.
  assert.equal(find('com.google.mlkit.vision.documentscanner.internal.GmsDocumentScanningDelegateActivity').exported, 'false');
  assert.deepEqual(components.filter(item => item.name.startsWith('com.google.mlkit.vision.documentscanner.')).map(item => item.name).sort(), ['com.google.mlkit.vision.documentscanner.internal.GmsDocumentScanningDelegateActivity']);
  // No foreground service, in permission or component; no typed foreground-service permission; no debug or spike component; not debuggable.
  assert.ok(!/FOREGROUND_SERVICE/.test(xml), 'no foreground-service permission');
  assert.ok(!components.some(item => /SystemForegroundService/.test(item.name)), 'no foreground-service component');
  assert.ok(!/android:debuggable="true"|Spike|spike/.test(xml));
  assert.ok(!/networkSecurityConfig|usesCleartextTraffic="true"/.test(xml));
  for (const blocked of blockedPermissions) assert.ok(!xml.includes(`"${blocked}"`), blocked);
});
