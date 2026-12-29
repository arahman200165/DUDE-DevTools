# 32-SS6 spike 1052: Google guests and phone keys (results)

Date: 2026-12-29. **Verdict: GO with plan changes.** Nothing was run against a real Google account or a real phone (or an emulator). Google rules come from Google's pages fetched on this date; Android facts come from the Android reference and the published package sources; Hub facts come from the code and one probe on a temporary Hub.

Probe (from the repository root): `npx vitest run --config docs/delivery/spikes/ss6/identity/vitest.config.mts` (passed; writes `route-credentials.json`). It is outside every repository gate.

## 0. Summary

| # | Proof | Result |
|---|---|---|
| A1 | Verified-email claim | Available. `email_verified` is already parsed (`verify-id-token.ts`), but is informational only today |
| A2 | Guest flow on the owner's OAuth client | Same client, redirect URI and scope `openid email`; needs a migration and code changes |
| A3 | Testing / In production rules | Basic-scope guests are exempt from the test-user list and 7-day expiry by the docs; live proof owed |
| A4 | Gmail scopes on the same client | Publishing does not force verification (personal-use exemption); the owner sees the unverified screen |
| A5 | Invite email scope | No new Google or Microsoft scope; new sender code and Hub-recorded consent |
| B1 | Biometric-bound Keystore credential on the phone | Possible; neither Expo package is installed |
| B2 | 30-day credential to 15-minute token | Buildable, but must NOT be an owner bearer (`dob_`) session |

## A. Google guest sign-in

### As built

- Scope `openid email` (`auth/oidc/constants.ts`), code flow with PKCE S256, `state`, `nonce`, `prompt=select_account`; no `hd`, no `login_hint`, no `include_granted_scopes`, no offline access. The access token is discarded.
- Checked: RS256 signature, `iss`, `aud`, `azp`, `exp`, `nbf`, `iat` freshness, `nonce`, `sub`. Returned: `sub`, `issuer`, `email` (display text), `emailVerified`. Identity binds by `sub` only, which matches Google's guidance ([OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)).
- `hd` is not extracted. Google says it is authoritative for an address only when it ends in `@gmail.com`, or `email_verified` is true and `hd` is set; for third-party addresses `email_verified` can be true although ownership has since changed ([verify ID tokens](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)).

### What an `invite` / `guest` purpose changes

- `oidc_flows` (migration `0011-oidc.ts`) has `CHECK (purpose IN ('signin','link'))` and a second CHECK tying owner and session to the purpose. SQLite cannot alter a CHECK: a new migration must rebuild the table (rows are transient and scrubbed) and add a column for the invite hash.
- **Silent-downgrade hazard:** `client.ts` `begin()` turns every purpose other than `link` into `signin`. Widening `OidcFlowPurpose` alone still type-checks and starts a sign-in flow. `flows.start`, `BeginInput` and `routes/oidc.ts` callback all need explicit branches (the callback creates an owner session for anything that is not `link`, after matching the owner's linked `sub`).
- The callback stays session-less. The guest cookie must be a different name that owner credential classification ignores; the owner testing as a guest in the same browser holds both.
- Invite binding: require `emailVerified === true` (strictly; absent refuses), compare case-insensitively with no dot or plus folding, and extract `hd`. The one-time invite link is the second factor; a copied link plus a matching non-authoritative third-party address is the weak case.

### Google's current rules

- **Testing:** at most 100 test users, warning screen, authorizations and refresh tokens expire after 7 days. **Exception:** apps requesting only name, email and profile (`openid`, `userinfo.*`): users need not be on the list, see no warning and do not expire. "If your app requests any other OAuth scopes, then this exception does not apply." ([Manage app audience](https://support.google.com/cloud/answer/15549945), [OAuth 2.0](https://developers.google.com/identity/protocols/oauth2)). The page does not say whether that means per authorization request or per project (this project also asks for Gmail scopes): live proof.
- **In production:** open to any Google account. The unverified-app screen and the 100-new-user lifetime cap are tied to sensitive or restricted scopes ([Unverified apps](https://support.google.com/cloud/answer/7454865)). No page says in one sentence that an `openid email` request on a project that also has restricted scopes is free of both: inferred, live proof.
- **Verification:** not needed for apps used by fewer than 100 people you know; they click through the warning and the cap stays ([When verification is not needed](https://support.google.com/cloud/answer/13464323), [restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)).
- **Never pick "Personal mode"** (same page): it restricts the client to the creator's account and is a one-time choice, so every guest would be locked out.
- `gmail.readonly` is restricted and `gmail.send` is sensitive ([Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)). Publishing for guests therefore does not force restricted-scope verification (which would need a yearly security assessment) as long as you do not submit and stay under 100 users. The owner sees the unverified screen when consenting to Gmail.
- **Recommendation:** publish to In production. In Testing the owner's Gmail capture and send refresh tokens die every 7 days (SS1 acceptance already says to publish for Drive). Tokens issued while in Testing should be re-consented after publishing (not stated by the pages read: live proof).
- Not checked: whether a Workspace administrator blocks a guest's work account from an unverified app; how the consent screen names an unverified app.

### Invite email

- `gmail.send` and `Mail.Send` already allow any recipient: **no new scope**.
- As built the digest cannot express another recipient: `gmail-sender.ts`, `graph-sender.ts` and `mime-builder.ts` take one address used as From and To. Invites need a separate, strictly validated sender and MIME path; do not add a recipient parameter to the digest.
- "Needs re-consent" (PD-269) cannot be enforced by Google, because the existing grant is identical. The Hub must record an invite-sending consent of its own per connection.
- Send access hangs off a connected mail-capture connection (`startConsent(connectionId)`, account must match). With no Gmail or Microsoft connection, or IMAP only, only copy-link works.

## B. Android

### Packages

- Neither `expo-secure-store` nor `expo-local-authentication` is in `apps/mobile/package.json` or `node_modules`. SDK 57 versions: 57.0.4 (docs recommendation) and 57.0.3.
- `expo-local-authentication` returns a yes/no that is not bound to any key: not enough for PD-283, not needed.
- `expo-secure-store` 57.0.4 source, `requireAuthentication: true`: AES-GCM Keystore key with `setUserAuthenticationRequired(true)` and no validity window, so **every** read and write shows `BiometricPrompt` with a `CryptoObject`; `BIOMETRIC_STRONG` only, **no PIN fallback** ([docs](https://docs.expo.dev/versions/v57.0.0/sdk/securestore/)).
- **Re-enrolment:** a per-use key is irreversibly invalidated when a new biometric is enrolled, all are removed, or the screen lock is removed ([KeyGenParameterSpec.Builder](https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder)). The module catches `KeyPermanentlyInvalidatedException` and `getItemAsync` returns `null`: the app must treat null as "enter the password again". Reinstall also yields null.
- Both routes (Expo module or native code) add `USE_BIOMETRIC`; `androidx.biometric` 1.1.0 (the module's dependency) also declares `USE_FINGERPRINT`. Update `with-android-privacy.cjs` `allowedPermissions`, `tests/mobile-native-privacy.test.mjs` and `apps/mobile/AGENTS.md`. The module's config plugin must get `configureAndroidBackup: false` (the app has its own backup rules).
- **Recommendation:** add the method to the existing closed native module `dude-devtools-hub` (beside `DeviceIdentity.kt`, which already wraps seeds in Keystore, without user auth) so the 30-day secret never enters JS. `expo-secure-store` is the cheaper alternative. `MainActivity` is a `FragmentActivity`, minSdk 29.
- The Hub cannot verify that a biometric was used (no attestation). Biometrics are a phone-side gate only; say so.

### Vault token today

`apps/mobile/src/savesphere/vault/controller.ts` `unlock(password)` to `hub-port.ts` `mintToken` (device token plus password) to `POST /api/v1/savesphere/vault/token` (`server/routes/savesphere-vault.ts`, `auth/vault-tokens.ts`, table `vault_tokens`, `dude-devtools.db` migration 0014). `dvt_`, 10 minutes default, 15 maximum, one per device, held in memory, nothing stored. Accepted only by the listed vault routes. Revoked by `revokeAllSessions` (`auth/sessions.ts`), device revoke (`devices/registry.ts`); scrubbed from backups.

### An owner credential already exists (plan statement is wrong)

`POST /api/v1/auth/owner/bearer` (`routes/devices.ts`, used by `apps/device-agent/src/hub/owner-session.ts`) exchanges a device token plus password for a `dob_` session: 30 minutes idle, 12 hours absolute, **always stepped up**. The phone does not call it. PD-283's token must not reuse it, or it would satisfy step-up and unlock the vault.

### What the 30-day credential needs

- Migration: `mobile_owner_credentials` (hash only, device, owner, absolute 30-day expiry, last used, revoked) and short tokens with a new prefix (`sessions.kind` is CHECK-limited to `cookie`/`bearer`, so use new tables).
- Routes: mint (`requireDevice` + password through `checkOwnerPassword`, platform `android`; phones are device `kind` `desktop`), exchange (`requireDevice` + secret, throttled), revoke. Device-bound means both the device token and the secret are required, and the credential row's device must match.
- A resolver with `isSteppedUp` false, and fixes to the three places that read `owner.kind === 'bearer' ? at : ...` (`savesphere-export.ts`, `savesphere-import.ts`, `savesphere-vault.ts`). `requireVaultAccess` must refuse it; no WebSocket in `ws-auth.ts`.
- Revocation in `revokeAllSessions`, device revoke and unenroll, owner reset; add to `SCRUBBED_TABLES` and the classification specs; audit events; Devices list; api-client methods.
- Phone: token in memory only, dropped on background.

### Which owner routes accept it today

- A new prefix: **none** (unknown bearer prefixes fail closed with 401).
- A `dob_` bearer (probe): 304 of 356 non-anonymous HTTP routes answer other than 401/403, **including the 43 routes gated by step-up before the handler** (purge, pairing codes, recovery codes, AI keys, mail connections, revoke-all preview, and more). Some of the 52 refusals are data refusals (wrong dummy password, missing confirmation), not credential refusals. In-handler step-up (export with vault, import, vault) also passes for a bearer (code).
- A device token `ddt_`: 19 routes (device self, replica, reachability echo) plus consent-gated ones (capture, upload, notifications) that the probe's device had not enabled. Lists in `route-credentials.json`.

## Plan changes

1. **PD-269/1054+:** migration rebuilding `oidc_flows`; explicit purpose branches (fix the `begin()` default); extract `hd`; require `email_verified === true`.
2. **PD-269:** invite mail is a new sender plus a Hub-recorded consent; no new OAuth scope; needs a connected mail account, else copy link.
3. **PD-268 / 1085 guide:** publish the OAuth app to In production, do not submit for verification, never Personal mode, re-consent Gmail afterwards. Drop "test-user limit" as a guest limit (25 guests is well under 100).
4. **PD-283:** correct "device credential only"; new credential kind, not `dob_`; a deny-by-default **allowlist** of route families (sharing, Copilot, summaries, related), not every `requireOwner` route.
5. **PD-279 vs PD-283 conflict:** creating an invite or public link needs step-up, which the phone token "never satisfies". Decide: a password entry stamps that mobile token stepped up for 5 minutes (recommended; extend `POST /auth/step-up`, which records nothing for bearers today), or the phone cannot create them.
6. **PD-283:** add `USE_BIOMETRIC` (and `USE_FINGERPRINT` if `androidx.biometric`) as a recorded permission decision; strong biometrics only, no PIN fallback; invalidation means password again.

## Owed live proofs

| Id | Needs | Pass |
|---|---|---|
| OWED-GOOGLE-GUEST-TESTING | Real client still in Testing with Gmail scopes; a second account not listed | Signs in with `openid email`, or record the refusal |
| OWED-GOOGLE-GUEST-PUBLISHED | Published client; non-owner account | No unverified screen, `email_verified` true, `hd` as expected |
| OWED-GOOGLE-OWNER-PUBLISHED | Owner account | Gmail re-consent works through the unverified screen; refresh token alive on day 8 |
| OWED-GOOGLE-INVITE-SEND | Real Gmail (and Microsoft) connection | Invite arrives, not in spam, link redeems |
| OWED-ANDROID-BIOMETRIC-KEY | Real phone | Prompt, hardware-backed key, works after reboot, exchange succeeds |
| OWED-ANDROID-BIOMETRIC-REENROLL | Real phone | New fingerprint, removing all, removing screen lock: password asked, no crash |
| OWED-ANDROID-BIOMETRIC-WEAK | Real phone with face unlock only | Refused cleanly with a clear message |
