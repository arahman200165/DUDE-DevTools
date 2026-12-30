package expo.modules.dudedevtoolshub

import android.app.Activity
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val SIGN_IN_PATH = "/api/v1/auth/owner/phone/sign-in"
private const val TOKEN_PATH = "/api/v1/auth/owner/phone/token"
private const val SIGN_OUT_PATH = "/api/v1/auth/owner/phone/sign-out"
private const val ALIAS = "dude.phone-owner.v1"

/** Where one call goes: the phone's stored enrollment, passed per call. */
internal class PhoneOwnerTarget(val origin: String, val pins: List<String>, val publicCaDomain: String?, val deviceId: String, val deviceToken: String)

/**
 * The Android owner sign-in secret (32-SS6, Milestone 1082, PD-283). The Hub's 30-day `dpc_` secret is encrypted with a Keystore AES-GCM key that needs a STRONG biometric for every use
 * (no PIN fallback; re-enrolment or removing the screen lock destroys it) and kept in noBackup storage, bound to this device id and Hub origin. This class makes the calls that carry the
 * secret itself, so it never crosses the JavaScript bridge: the answers handed back have it removed. The password crosses once, on its way to the Hub, and is not kept.
 */
internal class PhoneOwner(private val context: Context, private val transport: PinnedHubTransport) {
  private val file = File(context.noBackupFilesDir, "dude-phone-owner")
  private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  private val worker = Executors.newSingleThreadExecutor()

  private fun strongBiometrics(): Boolean {
    val manager = context.getSystemService(BiometricManager::class.java) ?: return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
    // Android 10 has no strength argument; key generation refuses a phone with no strong biometric enrolled.
    else @Suppress("DEPRECATION") (manager.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS)
  }

  private fun record(): JSONObject? = if (!file.exists()) null else try { JSONObject(String(AtomicFile(file).readFully(), Charsets.UTF_8)) } catch (error: Throwable) { forget(); null }

  /** Public facts only: whether a strong biometric is usable and what is stored (never the secret). */
  fun status(): Map<String, Any?> {
    val record = record()
    return mapOf(
      "biometrics" to strongBiometrics(),
      "stored" to record?.let { mapOf("deviceId" to it.getString("deviceId"), "origin" to it.getString("origin"), "credentialExpiresAt" to it.getString("credentialExpiresAt")) },
    )
  }

  @Synchronized fun forget() {
    AtomicFile(file).delete()
    store.deleteEntry(ALIAS)
  }

  private fun newEncryptCipher(): Cipher {
    store.deleteEntry(ALIAS)
    val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256)
      // No validity window: every use needs a new biometric.
      .setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(builder.build())
    generator.generateKey()
    return Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, store.getKey(ALIAS, null) as SecretKey) }
  }

  private fun post(target: PhoneOwnerTarget, path: String, body: JSONObject?): Map<String, Any> =
    transport.request(target.origin, target.pins, "POST", path, mapOf("Authorization" to "Bearer ${target.deviceToken}"), body?.toString(), target.publicCaDomain)

  private fun answer(status: Int, body: String, stored: Boolean): Map<String, Any?> = mapOf("outcome" to "response", "status" to status, "body" to body, "stored" to stored)
  private val none = mapOf<String, Any?>("outcome" to "none")
  private val cancelled = mapOf<String, Any?>("outcome" to "cancelled")

  /** Shows the system prompt for [cipher]. Exactly one of the two callbacks runs, on the worker thread. */
  private fun authenticate(activity: Activity, cipher: Cipher, title: String, onSuccess: (Cipher) -> Unit, onCancel: () -> Unit) {
    var done = false
    fun finish(run: () -> Unit) { synchronized(this) { if (done) return; done = true }; worker.execute(run) }
    activity.runOnUiThread {
      try {
        val builder = BiometricPrompt.Builder(activity)
          .setTitle(title)
          .setNegativeButton("Cancel", activity.mainExecutor) { _, _ -> finish(onCancel) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        builder.build().authenticate(BiometricPrompt.CryptoObject(cipher), CancellationSignal(), activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            val unlocked = result.cryptoObject?.cipher
            finish { if (unlocked == null) onCancel() else onSuccess(unlocked) }
          }
          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) { finish(onCancel) }
        })
      } catch (error: Throwable) { finish(onCancel) }
    }
  }

  /** Password sign-in. With a strong biometric the 30-day secret is stored behind it; otherwise only the 15-minute token exists. */
  fun signIn(activity: Activity?, target: PhoneOwnerTarget, password: String, done: (Result<Map<String, Any?>>) -> Unit) {
    worker.execute {
      try {
        val persist = activity != null && strongBiometrics()
        val response = post(target, SIGN_IN_PATH, JSONObject().put("password", password).put("persist", persist))
        val status = response["status"] as Int
        if (status != 200) { done(Result.success(answer(status, response["body"] as String, false))); return@execute }
        // Whatever was stored belongs to the credential this sign-in just ended.
        forget()
        val body = JSONObject(response["body"] as String)
        val secret = if (body.isNull("secret")) null else body.getString("secret")
        body.remove("secret")
        val clean = body.toString()
        if (secret == null || activity == null) { done(Result.success(answer(200, clean, false))); return@execute }
        val cipher = try { newEncryptCipher() } catch (error: Throwable) { null }
        if (cipher == null) {
          // No usable key after all (Android 10 cannot say so in advance): end the 30-day credential and take a token only.
          post(target, SIGN_OUT_PATH, null)
          val again = post(target, SIGN_IN_PATH, JSONObject().put("password", password).put("persist", false))
          done(Result.success(answer(again["status"] as Int, again["body"] as String, false)))
          return@execute
        }
        authenticate(activity, cipher, "Keep this phone signed in", { unlocked ->
          try {
            unlocked.updateAAD(aad(target.deviceId, target.origin))
            val record = JSONObject().put("deviceId", target.deviceId).put("origin", target.origin).put("credentialExpiresAt", body.getString("credentialExpiresAt"))
              .put("data", b64(unlocked.doFinal(secret.toByteArray(Charsets.UTF_8)))).put("iv", b64(unlocked.iv))
            val atomic = AtomicFile(file)
            val output = atomic.startWrite()
            try { output.write(record.toString().toByteArray(Charsets.UTF_8)); atomic.finishWrite(output) } catch (error: Throwable) { atomic.failWrite(output); throw error }
            done(Result.success(answer(200, clean, true)))
          } catch (error: Throwable) { forget(); done(Result.success(answer(200, clean, false))) }
        }, {
          // Declined: end the credential the Hub just made, so nothing unheld stays listed under Devices.
          forget()
          try { post(target, SIGN_OUT_PATH, null) } catch (error: Throwable) { /* it expires by itself */ }
          done(Result.success(cancelled))
        })
      } catch (error: Throwable) { done(Result.failure(error)) }
    }
  }

  /** Biometric, then exchange the stored secret for a 15-minute token. `none` means the password is needed again. */
  fun token(activity: Activity?, target: PhoneOwnerTarget, done: (Result<Map<String, Any?>>) -> Unit) {
    worker.execute {
      try {
        val record = record()
        if (record == null) { done(Result.success(none)); return@execute }
        if (record.getString("deviceId") != target.deviceId || record.getString("origin") != target.origin) { forget(); done(Result.success(none)); return@execute }
        if (activity == null) { done(Result.success(cancelled)); return@execute }
        val cipher = try {
          val key = store.getKey(ALIAS, null) as SecretKey?
          if (key == null) null else Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, unb64(record.getString("iv")))) }
        } catch (error: KeyPermanentlyInvalidatedException) { null }
        if (cipher == null) { forget(); done(Result.success(none)); return@execute }
        authenticate(activity, cipher, "Sign in as the Hub owner", { unlocked ->
          try {
            unlocked.updateAAD(aad(target.deviceId, target.origin))
            val secret = String(unlocked.doFinal(unb64(record.getString("data"))), Charsets.UTF_8)
            val response = post(target, TOKEN_PATH, JSONObject().put("secret", secret))
            val status = response["status"] as Int
            // Only the Hub saying this secret is dead removes it; a lockout or a network fault keeps it.
            if (status == 401) forget()
            done(Result.success(answer(status, response["body"] as String, status != 401)))
          } catch (error: Throwable) { done(Result.failure(error)) }
        }, { done(Result.success(cancelled)) })
      } catch (error: Throwable) { done(Result.failure(error)) }
    }
  }

  private fun aad(deviceId: String, origin: String): ByteArray = "$deviceId|$origin".toByteArray(Charsets.UTF_8)
  private fun unb64(value: String): ByteArray = java.util.Base64.getUrlDecoder().decode(value)
}
