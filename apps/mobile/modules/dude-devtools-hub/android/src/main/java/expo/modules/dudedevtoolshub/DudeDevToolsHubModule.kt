package expo.modules.dudedevtoolshub

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class DudeDevToolsHubModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val identity by lazy { DeviceIdentity(appContext.reactContext ?: throw Exceptions.ReactContextLost()) }
  private val transport by lazy { PinnedHubTransport { sendEvent("socket", it) } }
  private val phoneOwner by lazy { PhoneOwner(appContext.reactContext ?: throw Exceptions.ReactContextLost(), transport) }
  /** A pinned-transport failure keeps its message (the JS layer reads the pin and public-CA codes from it). */
  private fun settle(promise: Promise): (Result<Map<String, Any?>>) -> Unit = { result ->
    result.fold({ promise.resolve(it) }, { promise.reject(CodedException("ERR_PHONE_OWNER", it.message ?: "The owner sign-in could not be completed.", null)) })
  }
  private fun <T> identityCall(fn: () -> T): T = try { fn() } catch (error: IllegalArgumentException) {
    throw CodedException("ERR_IDENTITY_INPUT", "Invalid device identity proof input.", null)
  } catch (error: Throwable) {
    throw CodedException("ERR_KEY_UNAVAILABLE", "Android device signing identity is unavailable. Review a new pairing to repair this device.", null)
  }
  override fun definition() = ModuleDefinition {
    Name("DudeDevToolsHub")
    Events("socket")
    AsyncFunction("prepareKey") { environmentId: String, installId: String -> identityCall { identity.prepare(environmentId, installId) } }
    AsyncFunction("publicKey") { ref: String -> identityCall { identity.publicKey(ref) } }
    AsyncFunction("signEnrollment") { ref: String, hub: String, code: String, device: String -> identityCall { identity.signEnrollment(ref, hub, code, device) } }
    AsyncFunction("signChallenge") { ref: String, hub: String, nonce: String, device: String -> identityCall { identity.signChallenge(ref, hub, nonce, device) } }
    // Erasing the device identity (disconnect or re-pair) also forgets the owner sign-in bound to it.
    AsyncFunction("deleteKey") { ref: String -> identityCall { identity.delete(ref); phoneOwner.forget() } }
    // Android owner sign-in (32-SS6, PD-283): the 30-day secret stays on this side of the bridge.
    AsyncFunction("phoneOwnerStatus") { phoneOwner.status() }
    AsyncFunction("phoneOwnerForget") { phoneOwner.forget() }
    AsyncFunction("phoneOwnerSignIn") { origin: String, pins: List<String>, publicCaDomain: String?, deviceId: String, deviceToken: String, password: String, promise: Promise ->
      phoneOwner.signIn(appContext.currentActivity, PhoneOwnerTarget(origin, pins, publicCaDomain, deviceId, deviceToken), password, settle(promise))
    }
    AsyncFunction("phoneOwnerToken") { origin: String, pins: List<String>, publicCaDomain: String?, deviceId: String, deviceToken: String, promise: Promise ->
      phoneOwner.token(appContext.currentActivity, PhoneOwnerTarget(origin, pins, publicCaDomain, deviceId, deviceToken), settle(promise))
    }
    AsyncFunction("randomBytes") { length: Int -> identity.randomBytes(length) }
    Function("randomBytesSync") { length: Int -> identity.randomBytes(length) }
    AsyncFunction("certificatePin") { pem: String -> PinnedHubTransport.pemPin(pem) }
    // Calls run on the queue all Expo modules share, except one that waits on an AI provider: that one moves off it so nothing else stalls behind it (Milestone 1107).
    AsyncFunction("request") Coroutine { origin: String, pins: List<String>, method: String, path: String, headers: Map<String, String>, body: String?, publicCaDomain: String? ->
      val call = { transport.request(origin, pins, method, path, headers, body, publicCaDomain) }
      if (PinnedHubTransport.waitsOnModel(method, path)) withContext(Dispatchers.IO) { call() } else call()
    }
    // A file range crosses the bridge as a path plus [offset, length], never as bytes; `resolvePrivateFile` admits only the capture queue and the cache folder (32-SS3, PD-186).
    AsyncFunction("putFileRange") { origin: String, pins: List<String>, path: String, token: String, filePath: String, range: List<Double>, sha256: String?, publicCaDomain: String? ->
      require(range.size == 2) { "Invalid file range" }
      transport.putFileRange(origin, pins, path, token, resolvePrivateFile(filePath, privateFileRoots(context)), range[0].toLong(), range[1].toLong(), sha256, publicCaDomain)
    }
    AsyncFunction("sha256Range") { filePath: String, offset: Double, length: Double -> transport.sha256Range(resolvePrivateFile(filePath, privateFileRoots(context)), offset.toLong(), length.toLong()) }
    // The Hub target the background uploader reads (no secret in it): written after enrollment and each pin refresh, cleared on disconnect.
    AsyncFunction("setCaptureUploadTarget") { json: String -> UploaderTarget.write(context, json) }
    AsyncFunction("clearCaptureUploadTarget") { UploaderTarget.clear(context) }
    // The capture upload job (Milestone 903, PD-186): ONE WorkManager job, never both it and the foreground drain on the queue. `scheduleCaptureUpload` replaces waiting work with an immediate run
    // (or nudges a running worker); `captureUploadStatus` says whether the job is running or waiting and what the last run did; the foreground drain takes the queue with `begin...`/`end...`.
    AsyncFunction("scheduleCaptureUpload") { CaptureUploadScheduler.schedule(context) }
    AsyncFunction("cancelCaptureUpload") { CaptureUploadScheduler.cancel(context) }
    AsyncFunction("captureUploadStatus") { CaptureUploadScheduler.status(context) }
    AsyncFunction("beginCaptureForegroundUpload") { CaptureUploadScheduler.beginForeground() }
    AsyncFunction("endCaptureForegroundUpload") { CaptureUploadScheduler.endForeground() }
    AsyncFunction("openSocket") { id: String, origin: String, pins: List<String>, token: String, publicCaDomain: String? -> transport.open(id, origin, pins, token, publicCaDomain) }
    AsyncFunction("sendSocket") { id: String, text: String -> transport.send(id, text) }
    AsyncFunction("closeSocket") { id: String -> transport.close(id) }
    OnDestroy { transport.closeAll() }
  }
}
