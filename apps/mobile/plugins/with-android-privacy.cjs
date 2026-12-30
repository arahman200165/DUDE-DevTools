const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

const domains = ['root', 'file', 'database', 'sharedpref', 'external'];
const excludes = domains.map(domain => `    <exclude domain="${domain}" path="." />`).join('\n');
const backupRules = `<?xml version="1.0" encoding="utf-8"?>\n<full-backup-content>\n${excludes}\n</full-backup-content>\n`;
const extractionRules = `<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules>\n  <cloud-backup>\n${excludes}\n  </cloud-backup>\n  <device-transfer>\n${excludes}\n  </device-transfer>\n</data-extraction-rules>\n`;
/** Permissions that no dependency may re-introduce (file/photo access goes through SAF and the Photo Picker; Wi-Fi state is not needed). */
const blockedPermissions = [
  'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO', 'android.permission.READ_MEDIA_AUDIO',
  'android.permission.RECORD_AUDIO', 'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.ACCESS_WIFI_STATE',
];
/**
 * The only permissions DUDE-DevTools Preview may declare (merged manifest), see tests/mobile-native-privacy.test.mjs. WAKE_LOCK and RECEIVE_BOOT_COMPLETED are the normal permissions that the one capture
 * upload job (androidx.work, PD-186, Milestone 903) merges in; its FOREGROUND_SERVICE is stripped by `with-savesphere-capture.cjs`. The merged manifest also holds the own-package
 * `<applicationId>.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` (androidx.core), which is not a system permission and is asserted separately.
 *
 * RECORDED SECURITY DECISION (32-SS5, Milestones 1004 and 1040, PD-260, PD-263): POST_NOTIFICATIONS (requested in context from Settings, with an in-app fallback when denied) and SCHEDULE_EXACT_ALARM (only the owner's
 * opt-in "exact timing": denied by default, granted by the owner in the system "Alarms & reminders" screen) are declared by the `dude-devtools-alarms` module's own manifest for the local reminder alarms. RECEIVE_BOOT_COMPLETED
 * (already merged by WorkManager) now also serves that module's non-exported boot receiver. NEVER USE_EXACT_ALARM (Google Play restricts it to alarm-clock, timer and calendar apps), FOREGROUND_SERVICE, a new WAKE_LOCK
 * or a network permission for reminders.
 *
 * RECORDED SECURITY DECISION (32-SS6, Milestone 1082, PD-283 as amended by spike 1052): USE_BIOMETRIC, declared by the `dude-devtools-hub` module, for the platform biometric prompt that unlocks the
 * Keystore key holding the owner sign-in secret. Strong biometrics only, no PIN fallback. It is a normal permission (no runtime prompt); USE_FINGERPRINT is not used.
 */
const allowedPermissions = [
  'android.permission.INTERNET', 'android.permission.CAMERA', 'android.permission.VIBRATE', 'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.WAKE_LOCK', 'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.USE_BIOMETRIC',
];
function applyPrivacy(application) {
  application.$ = { ...application.$, 'android:allowBackup': 'false', 'android:usesCleartextTraffic': 'false', 'android:fullBackupContent': '@xml/dude_backup_rules', 'android:dataExtractionRules': '@xml/dude_data_extraction_rules' };
  return application;
}
module.exports = function withAndroidPrivacy(config) {
  config = withAndroidManifest(config, mod => { mod.modResults.manifest.application.forEach(applyPrivacy); return mod; });
  // Adds <uses-permission tools:node="remove"> so library manifests (expo-file-system, expo-image-picker, expo-network) cannot re-add them.
  config = AndroidConfig.Permissions.withBlockedPermissions(config, blockedPermissions);
  return withDangerousMod(config, ['android', async mod => {
    const dir = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'dude_backup_rules.xml'), backupRules);
    await fs.writeFile(path.join(dir, 'dude_data_extraction_rules.xml'), extractionRules);
    return mod;
  }]);
};
module.exports.applyPrivacy = applyPrivacy;
module.exports.backupRules = backupRules;
module.exports.extractionRules = extractionRules;
module.exports.blockedPermissions = blockedPermissions;
module.exports.allowedPermissions = allowedPermissions;
