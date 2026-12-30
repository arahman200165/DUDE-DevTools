package expo.modules.dudedevtoolshub

import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

/** The credentials the JSON bridge carries here: the device token (`ddt_`) and the phone owner token (`dpt_`, PD-283). An owner session (`dob_`) is refused before any socket. */
class JsonBearerTest {
  private val transport = PinnedHubTransport { }
  // Port 1 on loopback has no listener: an accepted header gets as far as connecting and fails there.
  private fun send(value: String) = transport.request("https://127.0.0.1:1/", listOf("A".repeat(43)), "GET", "/api/v1/hello", mapOf("authorization" to value), null)

  @Test fun acceptsTheDeviceAndPhoneOwnerTokens() {
    for (prefix in listOf("ddt", "dpt")) assertThrows(IOException::class.java) { send("Bearer ${prefix}_${"a".repeat(43)}") }
  }

  @Test fun refusesAnyOtherCredential() {
    for (value in listOf("Bearer dob_${"a".repeat(43)}", "Bearer dpc_${"a".repeat(43)}", "Bearer dpt_short", "Basic abc")) assertThrows(IllegalArgumentException::class.java) { send(value) }
  }
}
