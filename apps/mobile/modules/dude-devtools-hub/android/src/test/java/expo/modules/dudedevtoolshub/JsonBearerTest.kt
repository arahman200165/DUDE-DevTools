package expo.modules.dudedevtoolshub

import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** The credentials the JSON bridge carries here: the device token (`ddt_`) the phone owner token (`dpt_`, PD-283) and, on vault routes only, the vault token (`dvt_`, PD-177). An owner session (`dob_`) is refused before any socket. */
class JsonBearerTest {
  private val transport = PinnedHubTransport { }
  // Port 1 on loopback has no listener: an accepted header gets as far as connecting and fails there.
  private fun send(value: String, path: String = "/api/v1/hello") = transport.request("https://127.0.0.1:1/", listOf("A".repeat(43)), "GET", path, mapOf("authorization" to value), null)

  @Test fun acceptsTheDeviceAndPhoneOwnerTokens() {
    for (prefix in listOf("ddt", "dpt")) assertThrows(IOException::class.java) { send("Bearer ${prefix}_${"a".repeat(43)}") }
  }

  @Test fun acceptsTheVaultTokenOnVaultRoutesOnly() {
    val value = "Bearer dvt_${"a".repeat(43)}"
    assertThrows(IOException::class.java) { send(value, "/api/v1/savesphere/vault/status") }
    assertThrows(IllegalArgumentException::class.java) { send(value, "/api/v1/hello") }
    assertThrows(IllegalArgumentException::class.java) { send(value, "/api/v1/savesphere/items") }
  }

  @Test fun aRunSessionNeverCarriesTheVaultToken() {
    transport.runSession("https://127.0.0.1:1/", listOf("A".repeat(43))).use { run ->
      val headers = mapOf("authorization" to "Bearer dvt_${"a".repeat(43)}")
      assertThrows(IllegalArgumentException::class.java) { run.request("GET", "/api/v1/savesphere/vault/status", headers, null) }
    }
  }

  @Test fun onlyTheModelCallsGetTheLongWait() {
    for (path in listOf("copilot/ask", "copilot/preview", "summaries", "summaries/preview")) assertTrue(PinnedHubTransport.waitsOnModel("POST", "/api/v1/savesphere/$path"))
    for (path in listOf("copilot/threads", "captures", "vault/unlock", "export")) assertFalse(PinnedHubTransport.waitsOnModel("POST", "/api/v1/savesphere/$path"))
    assertFalse(PinnedHubTransport.waitsOnModel("GET", "/api/v1/savesphere/summaries"))
  }

  @Test fun refusesAnyOtherCredential() {
    for (value in listOf("Bearer dob_${"a".repeat(43)}", "Bearer dpc_${"a".repeat(43)}", "Bearer dpt_short", "Basic abc")) assertThrows(IllegalArgumentException::class.java) { send(value) }
  }
}
