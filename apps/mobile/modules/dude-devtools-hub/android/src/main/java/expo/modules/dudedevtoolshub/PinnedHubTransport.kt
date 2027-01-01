package expo.modules.dudedevtoolshub

import okhttp3.Call
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.ByteString
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.InetAddress
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

internal fun certificatePin(cert: X509Certificate): String = b64(MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded))

/** Trust is checked DURING TLS handshake, before OkHttp can write HTTP headers or the WSS upgrade. Pin is sole identity. */
internal class PinTrustManager(private val pins: Set<String>) : X509TrustManager {
  init { require(pins.isNotEmpty() && pins.size <= 32 && pins.all { Regex("^[A-Za-z0-9_-]{43}$").matches(it) }) }
  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) { throw CertificateException("Client trust unsupported") }
  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    if (chain.isEmpty() || certificatePin(chain[0]) !in pins) throw CertificateException("tls-pin-mismatch")
  }
  fun matches(cert: X509Certificate): Boolean = certificatePin(cert) in pins
}

/** What a TLS failure of a `public-ca` connection looks like to the JS layer (the pinned mode keeps `tls-pin-mismatch`). */
internal const val PUBLIC_CA_UNTRUSTED = "tls-public-ca-untrusted"
/** A `public-ca` origin that is not https on exactly the stored domain, or a stored domain that is not a public DNS name. Nothing was sent. */
internal const val TRUST_ORIGIN_REFUSED = "trust-origin-refused"

/** Same pattern and reserved suffixes as `isPublicCaDomain` in `@dude-devtools/contracts/hub` (trust.schema.ts): a lower-case public DNS name, never an IP literal. */
private val PUBLIC_CA_DOMAIN = Regex("^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$")
private val RESERVED_SUFFIXES = setOf("local", "localhost", "localdomain", "internal", "lan", "home", "corp", "invalid", "test", "example")
internal fun isPublicCaDomain(value: String): Boolean = PUBLIC_CA_DOMAIN.matches(value) && value.substringAfterLast('.') !in RESERVED_SUFFIXES

/**
 * How one connection verifies the Hub (32-SS1, Milestone 839, PD-143). Chosen from the device's STORED enrollment by the JS layer, never from anything
 * a Hub sent. `Pinned` is the original mode. `PublicCa` verifies the ordinary chain against the system roots and the host name against exactly `domain`.
 */
internal sealed class HubTrust {
  class Pinned(val pins: List<String>) : HubTrust()
  class PublicCa(val domain: String) : HubTrust()
  companion object {
    /** `publicCaDomain == null` is the pinned mode (and the only mode of a pre-839 caller); a non-null value must be a public DNS name. */
    fun of(pins: List<String>, publicCaDomain: String?): HubTrust {
      if (publicCaDomain == null) return Pinned(pins)
      require(isPublicCaDomain(publicCaDomain)) { TRUST_ORIGIN_REFUSED }
      return PublicCa(publicCaDomain)
    }
  }
}

/**
 * TEST SEAM ONLY (Milestone 839): the roots a `public-ca` client trusts (JVM tests; none keeps the platform default), and where it dials, so tests can use a
 * throwaway CA and loopback or the emulator's host alias while the TLS host name and SNI stay the trusted domain. It is a constructor parameter of [PinnedHubTransport] that nothing in `main` supplies: the Expo module, the
 * JS bridge and every Hub-provided value cannot reach it (`public-ca-trust-seam.spec.ts` scans for that).
 */
internal class PublicCaTestSeam(val sslSocketFactory: SSLSocketFactory? = null, val trustManager: X509TrustManager? = null, val dialAddress: InetAddress? = null) {
  // Roots are both or neither. Neither keeps the platform trust path, which is what the emulator acceptance (Milestone 840) exercises with a CA in the user store.
  init { require((sslSocketFactory == null) == (trustManager == null)) }
}

/** What one JSON call may send and take: its size cap in bytes (both ways), the bearer values its path accepts, and whether it gets the long transfer window. */
internal interface JsonPolicy {
  fun limit(path: String): Int
  fun bearerAllowed(path: String, value: String): Boolean
  fun longRunning(path: String): Boolean
}

/**
 * The default policy, and the only one a [PinnedHubTransport.RunSession] (the background uploader and capture worker) and a file range ever use: 4 MiB of JSON, and only the device token and the
 * phone's owner token (PD-283) as a bearer. Anything wider is chosen by the foreground JSON bridge ([PinnedHubTransport.request]) alone.
 */
internal object DeviceJsonPolicy : JsonPolicy {
  private val BEARER = Regex("^Bearer (ddt|dpt)_[A-Za-z0-9_-]{43}$")
  override fun limit(path: String): Int = PinnedHubTransport.MAX_JSON_BYTES
  override fun bearerAllowed(path: String, value: String): Boolean = BEARER.matches(value)
  override fun longRunning(path: String): Boolean = false
}

internal class PinnedHubTransport(private val publicCaTestSeam: PublicCaTestSeam? = null, private val emit: (Map<String, Any>) -> Unit) {
  companion object {
    const val MAX_JSON_BYTES = 4 * 1024 * 1024
    const val MAX_REALTIME_BYTES = 16 * 1024
    /** The Hub's largest negotiable upload chunk (UPLOAD_CHUNK_SIZE_MAX, 32 MiB): the most a file range may span. */
    const val MAX_CHUNK_BYTES = 32L * 1024 * 1024
    private const val RANGE_BUFFER_BYTES = 64 * 1024
    private val CHUNK_PATH = Regex("^/api/v1/(ingest/)?uploads/[A-Za-z0-9_-]{1,64}/chunks/[0-9]{1,9}$")
    /** The Copilot and summary calls that wait on an AI provider (PD-288; the Hub refuses a device token there). */
    private val MODEL_CALL_PATH = Regex("^/api/v1/savesphere/(copilot/(ask|preview)|summaries(/preview)?)$")
    fun waitsOnModel(method: String, path: String): Boolean = method == "POST" && MODEL_CALL_PATH.matches(path)
    private val DEVICE_TOKEN = Regex("^ddt_[A-Za-z0-9_-]{43}$")
    private val HEX_SHA256 = Regex("^[0-9a-f]{64}$")
    fun client(pins: List<String>): OkHttpClient = client(HubTrust.Pinned(pins), null)
    fun client(trust: HubTrust, seam: PublicCaTestSeam?): OkHttpClient {
      val builder = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS).writeTimeout(15, TimeUnit.SECONDS).callTimeout(15, TimeUnit.SECONDS)
      return when (trust) {
        is HubTrust.Pinned -> {
          val pinTrust = PinTrustManager(trust.pins.toSet())
          val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(pinTrust), null) }
          builder.sslSocketFactory(context.socketFactory, pinTrust)
            // A local-CA/self-signed Hub may be reached under an IP or a proxy name. Match desktop pin-only identity.
            .hostnameVerifier { _, session -> (session.peerCertificates.firstOrNull() as? X509Certificate)?.let(pinTrust::matches) == true }.build()
        }
        // Platform default trust manager (system roots only: no extra CA, no pins, no global trust-all) and OkHttp's default host name verifier, which
        // checks the certificate against the request host. `requestBuilder` has already pinned that host to the stored domain.
        is HubTrust.PublicCa -> {
          if (seam != null) {
            if (seam.sslSocketFactory != null && seam.trustManager != null) builder.sslSocketFactory(seam.sslSocketFactory, seam.trustManager)
            seam.dialAddress?.let { address -> builder.dns(object : Dns { override fun lookup(hostname: String): List<InetAddress> = listOf(address) }) }
          }
          builder.build()
        }
      }
    }
    fun pemPin(pem: String): String {
      require(pem.toByteArray(Charsets.UTF_8).size <= 64 * 1024) { "Certificate too large" }
      val cert = CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(pem.toByteArray(Charsets.UTF_8))) as X509Certificate
      return certificatePin(cert)
    }
  }
  private data class SocketEntry(var socket: WebSocket?, val client: OkHttpClient)
  private val sockets = ConcurrentHashMap<String, SocketEntry>()
  private fun requestBuilder(origin: String, path: String, trust: HubTrust): Request.Builder {
    val base = origin.toHttpUrl()
    require(base.scheme == "https" && base.username.isEmpty() && base.password.isEmpty() && base.encodedPath == "/" && base.query == null && base.fragment == null) { "HTTPS Hub origin required" }
    // A public-CA device trusts ONE domain: any other host (or an IP literal) is refused before a socket opens.
    if (trust is HubTrust.PublicCa) require(base.host == trust.domain) { TRUST_ORIGIN_REFUSED }
    require(path.startsWith("/api/v1/") && !path.contains('#') && !path.contains('\\') && !path.contains("..")) { "Invalid Hub path" }
    val url = base.resolve(path) ?: throw IllegalArgumentException("Invalid Hub path")
    require(url.scheme == "https" && url.host == base.host && url.port == base.port) { "Hub origin changed" }
    return Request.Builder().url(url).header("Accept", "application/json")
  }
  /** The bounded JSON answer of one call (shared by [request] and [putFileRange]): the media type must be JSON and the body at most [limit] bytes (the call's [JsonPolicy]). */
  private fun jsonResult(response: Response, limit: Int): Map<String, Any> {
    val responseBody = response.body ?: throw IOException("Missing JSON response")
    val mime = responseBody.contentType()
    if (mime?.subtype != "json" && mime?.subtype?.endsWith("+json") != true) throw IOException("Hub response must be JSON")
    if (responseBody.contentLength() > limit) throw IOException("Hub response too large")
    val source = responseBody.source()
    // Read one byte beyond the limit to detect a chunked/lying Content-Length without allocating an unbounded body.
    source.request((limit + 1).toLong())
    if (source.buffer.size > limit) throw IOException("Hub response too large")
    val text = source.readUtf8()
    return mapOf("status" to response.code, "headers" to mapOf("content-type" to (response.header("Content-Type") ?: "")), "body" to text)
  }
  /** The validated JSON request of one call (shared by [request] and [RunSession.request]): nothing is sent here, every check runs before a socket exists. */
  private fun jsonRequest(policy: JsonPolicy, trust: HubTrust, origin: String, method: String, path: String, headers: Map<String, String>, body: String?): Request {
    require(method in listOf("GET", "POST", "PUT", "PATCH", "DELETE")) { "Invalid method" }
    require(body == null || body.toByteArray(Charsets.UTF_8).size <= policy.limit(path)) { "Request too large" }
    val builder = requestBuilder(origin, path, trust)
    // The resolved path, so an encoded dot segment cannot carry a route-bound token to another route.
    val resolved = builder.build().url.encodedPath
    headers.forEach { (name, value) ->
      // Only what the policy accepts for this path; never an owner session.
      require(name.lowercase(java.util.Locale.ROOT) == "authorization" && policy.bearerAllowed(resolved, value)) { "Invalid Hub header" }
      builder.header(name, value)
    }
    val requestBody = if (body != null) body.toRequestBody("application/json".toMediaType()) else if (method in listOf("POST", "PUT", "PATCH")) "".toRequestBody("application/json".toMediaType()) else null
    return builder.method(method, requestBody).build()
  }
  /** The validated streaming chunk PUT of one call (shared by [putFileRange] and [RunSession.putFileRange]). */
  private fun rangeRequest(trust: HubTrust, origin: String, path: String, token: String, file: File, offset: Long, length: Long, sha256: String?): Request {
    require(CHUNK_PATH.matches(path)) { "Invalid Hub path" }
    require(DEVICE_TOKEN.matches(token)) { "Invalid device token" }
    require(sha256 == null || HEX_SHA256.matches(sha256)) { "Invalid chunk hash" }
    require(offset >= 0 && length in 1..MAX_CHUNK_BYTES && offset + length <= file.length()) { "Invalid file range" }
    val builder = requestBuilder(origin, path, trust).header("Authorization", "Bearer $token")
    if (sha256 != null) builder.header("X-Chunk-SHA256", sha256)
    val body = object : RequestBody() {
      override fun contentType() = "application/octet-stream".toMediaType()
      override fun contentLength() = length
      override fun isOneShot() = true
      override fun writeTo(sink: BufferedSink) {
        RandomAccessFile(file, "r").use { raf ->
          raf.seek(offset)
          val buffer = ByteArray(RANGE_BUFFER_BYTES)
          var left = length
          while (left > 0) {
            val n = raf.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
            if (n < 0) throw IOException("File is shorter than the declared range")
            sink.write(buffer, 0, n)
            left -= n
          }
        }
      }
    }
    return builder.put(body).build()
  }
  /** One blocking call: redirects are refused, the answer is the bounded JSON of [jsonResult], and a public-CA TLS failure is named for the JS layer. */
  private fun execute(call: Call, trust: HubTrust, policy: JsonPolicy): Map<String, Any> = try {
    call.execute().use { response ->
      if (response.code in 300..399) throw IOException("Hub redirects are refused")
      jsonResult(response, policy.limit(call.request().url.encodedPath))
    }
  } catch (error: SSLException) {
    // A public-CA failure (untrusted chain, expired, wrong host) carries no pin message of its own; name it for the JS layer.
    throw if (trust is HubTrust.PublicCa) IOException(PUBLIC_CA_UNTRUSTED, error) else error
  }
  /** The 10-minute window a chunk may take on a slow link: the per-operation timeouts stay and the whole call is no longer cut at the JSON client's 15 s. */
  private fun rangeClientOf(base: OkHttpClient): OkHttpClient = base.newBuilder().callTimeout(10, TimeUnit.MINUTES).writeTimeout(60, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
  /** A provider answer may take a minute or more, queue wait included: the desktop bridge waits 120 s too. */
  private fun modelClientOf(base: OkHttpClient): OkHttpClient = base.newBuilder().callTimeout(125, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).build()
  /** [publicCaDomain] null is the pinned mode (the pre-839 call shape); non-null verifies the public CA chain and host name for exactly that domain. */
  fun request(origin: String, pins: List<String>, method: String, path: String, headers: Map<String, String>, body: String?, publicCaDomain: String? = null): Map<String, Any> {
    val trust = HubTrust.of(pins, publicCaDomain)
    // The foreground JSON bridge (the screens' calls through the Expo module) is the one caller that gets the wider route policy.
    val policy = VaultBridgePolicy
    val request = jsonRequest(policy, trust, origin, method, path, headers, body)
    val client = client(trust, publicCaTestSeam).let { if (policy.longRunning(path)) rangeClientOf(it) else if (waitsOnModel(method, path)) modelClientOf(it) else it }
    try { return execute(client.newCall(request), trust, policy) } finally { client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
  }
  /**
   * Streams ONE byte range of an app-private file as a raw `application/octet-stream` PUT (32-SS3, Milestone 902, PD-186). JavaScript passes a path, an offset and a length and never bytes;
   * `Content-Length` is the exact range length (the Hub refuses chunked transfer with 411) and the body goes through a 64 KiB buffer, so memory does not grow with the chunk. The checks are
   * closed and run before any socket exists: the path must be an upload chunk route, the bearer a `ddt_` device token, the only extra header the chunk's SHA-256, and the range at most
   * [MAX_CHUNK_BYTES] inside the file ([file] is already a canonical private file, see `resolvePrivateFile`). Same pinned or public-CA trust as [request] (a wrong pin or certificate fails
   * during the TLS handshake, before any HTTP byte), redirects refused. Nothing here logs: the token, the chunk and the Hub's answer stay out of every log.
   */
  fun putFileRange(origin: String, pins: List<String>, path: String, token: String, file: File, offset: Long, length: Long, sha256: String?, publicCaDomain: String? = null): Map<String, Any> {
    val trust = HubTrust.of(pins, publicCaDomain)
    val request = rangeRequest(trust, origin, path, token, file, offset, length, sha256)
    val client = rangeClientOf(client(trust, publicCaTestSeam))
    try { return execute(client.newCall(request), trust, DeviceJsonPolicy) } finally { client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
  }
  /**
   * ONE HTTP client (one TLS setup, one connection pool) for a whole background upload run (32-SS3, Milestone 903, PD-186): a call made through [request] and [putFileRange] pays no new
   * handshake and no new client, and [cancel] aborts whatever call is blocking RIGHT NOW (WorkManager stopped the worker) instead of waiting for it to time out. The validation is the same
   * code as the per-call methods under [DeviceJsonPolicy], so a run session can never send more than that. After [cancel] or [close] every call throws before a socket is touched.
   */
  inner class RunSession(private val origin: String, pins: List<String>, publicCaDomain: String?) : AutoCloseable {
    private val trust = HubTrust.of(pins, publicCaDomain)
    private val jsonClient = client(trust, publicCaTestSeam)
    private val chunkClient = rangeClientOf(jsonClient)
    @Volatile private var ended = false
    /** The calls in flight. `Dispatcher.cancelAll` is not enough: a call leaves the dispatcher when its headers arrive, and a stalled body read would then be unreachable. */
    private val active = java.util.concurrent.ConcurrentHashMap.newKeySet<Call>()
    init { requestBuilder(origin, "/api/v1/hello", trust) } // a refused origin leaves nothing behind
    fun request(method: String, path: String, headers: Map<String, String>, body: String?): Map<String, Any> {
      if (ended) throw IOException("Canceled")
      return run(jsonClient, jsonRequest(DeviceJsonPolicy, trust, origin, method, path, headers, body))
    }
    fun putFileRange(path: String, token: String, file: File, offset: Long, length: Long, sha256: String?): Map<String, Any> {
      if (ended) throw IOException("Canceled")
      return run(chunkClient, rangeRequest(trust, origin, path, token, file, offset, length, sha256))
    }
    private fun run(client: OkHttpClient, request: Request): Map<String, Any> {
      val call = client.newCall(request)
      active.add(call)
      try {
        // A cancel that arrived between the check and the registration must still stop this call.
        if (ended) call.cancel()
        return execute(call, trust, DeviceJsonPolicy)
      } finally { active.remove(call) }
    }
    fun sha256Range(file: File, offset: Long, length: Long): String = this@PinnedHubTransport.sha256Range(file, offset, length)
    /** Cancels the call in flight (it throws an [IOException]) and every later one. Safe from any thread, any number of times. */
    fun cancel() { ended = true; active.forEach { it.cancel() }; jsonClient.dispatcher.cancelAll() }
    override fun close() { ended = true; jsonClient.connectionPool.evictAll(); jsonClient.dispatcher.executorService.shutdown() }
  }
  fun runSession(origin: String, pins: List<String>, publicCaDomain: String? = null): RunSession = RunSession(origin, pins, publicCaDomain)
  /** SHA-256 (lower-case hex) of one byte range of a private file, streamed through a 64 KiB buffer; the same range rules as [putFileRange]. */
  fun sha256Range(file: File, offset: Long, length: Long): String {
    require(offset >= 0 && length in 1..MAX_CHUNK_BYTES && offset + length <= file.length()) { "Invalid file range" }
    val digest = MessageDigest.getInstance("SHA-256")
    RandomAccessFile(file, "r").use { raf ->
      raf.seek(offset)
      val buffer = ByteArray(RANGE_BUFFER_BYTES)
      var left = length
      while (left > 0) {
        val n = raf.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
        if (n < 0) throw IOException("File is shorter than the declared range")
        digest.update(buffer, 0, n)
        left -= n
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }
  fun open(id: String, origin: String, pins: List<String>, token: String, publicCaDomain: String? = null) {
    val trust = HubTrust.of(pins, publicCaDomain)
    require(uuidPattern.matches(id) && !sockets.containsKey(id)) { "Invalid socket id" }
    require(Regex("^ddt_[A-Za-z0-9_-]{43}$").matches(token)) { "Invalid device token" }
    // The origin is checked against the trust BEFORE a client or a socket id exists, so a refused origin leaves nothing behind.
    val upgrade = requestBuilder(origin, "/api/v1/realtime", trust).header("Authorization", "Bearer $token").build()
    val client = client(trust, publicCaTestSeam).newBuilder().pingInterval(25, TimeUnit.SECONDS).build()
    val entry = SocketEntry(null, client)
    require(sockets.putIfAbsent(id, entry) == null) { "Socket id already open" }
    val socket = client.newWebSocket(upgrade, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) { emit(mapOf("id" to id, "kind" to "open")) }
      override fun onMessage(webSocket: WebSocket, text: String) {
        if (text.toByteArray(Charsets.UTF_8).size > MAX_REALTIME_BYTES) { webSocket.close(1009, "Message too large"); return }
        emit(mapOf("id" to id, "kind" to "message", "text" to text))
      }
      override fun onMessage(webSocket: WebSocket, bytes: ByteString) { webSocket.close(1003, "JSON text required") }
      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, reason) }
      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { release(id, client); emit(mapOf("id" to id, "kind" to "close", "code" to code)) }
      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        release(id, client)
        val causes = generateSequence(t as Throwable?) { it.cause }.toList()
        val pinMismatch = causes.any { it.message?.contains("tls-pin-mismatch") == true }
        val publicCaUntrusted = trust is HubTrust.PublicCa && causes.any { it is SSLException }
        emit(mapOf("id" to id, "kind" to "failure", "code" to (response?.code ?: 0), "error" to if (pinMismatch) "tls-pin-mismatch" else if (publicCaUntrusted) PUBLIC_CA_UNTRUSTED else "hub-unreachable"))
      }
    })
    synchronized(entry) {
      if (sockets[id] === entry) entry.socket = socket else socket.cancel()
    }
  }
  fun send(id: String, text: String): Boolean {
    require(text.toByteArray(Charsets.UTF_8).size <= MAX_REALTIME_BYTES) { "Message too large" }
    return sockets[id]?.socket?.send(text) ?: false
  }
  fun close(id: String) { sockets.remove(id)?.let { synchronized(it) { it.socket?.cancel() }; it.client.connectionPool.evictAll(); it.client.dispatcher.executorService.shutdown() } }
  fun closeAll() { sockets.keys.toList().forEach(::close) }
  private fun release(id: String, client: OkHttpClient) { sockets.remove(id); client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
}
