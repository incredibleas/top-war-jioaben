package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class PccHttpsTest {
    private val bodyBase = "https://${PccHttps.APK_HOST}/mobile/body/custom/main/"

    @Test
    fun acceptsCustomBodyManifestAndDigestObject() {
        val stamped = bodyBase + "latest.json?_t=1730000000000"
        assertEquals("_t=1730000000000", PccBridge.validateBodyUrl(stamped, true).query)
        PccBridge.validateBodyUrl(bodyBase + "latest.json", true)
        PccBridge.validateBodyUrl(bodyBase + "pocketcc-remote-1.2.3-ab12cd34.js", true)
        val explicitPort = bodyBase.replace(PccHttps.APK_HOST, "${PccHttps.APK_HOST}:443")
        assertEquals(443, PccBridge.validateBodyUrl(explicitPort + "latest.json", true).port)
    }

    @Test
    fun rejectsUrlsOutsideCustomBodyWhitelist() {
        val rejected = listOf(
            "https://${PccHttps.BODY_HOST}/extension/release/latest.json",
            bodyBase.replace("https://", "http://") + "latest.json",
            bodyBase.replace(PccHttps.APK_HOST, "${PccHttps.APK_HOST}.example") + "latest.json",
            bodyBase.replace(PccHttps.APK_HOST, "${PccHttps.APK_HOST}:444") + "latest.json",
            bodyBase.replace("https://", "https://user@") + "latest.json",
            "https://${PccHttps.APK_HOST}${PccHttps.APK_PATH_PREFIX}apk.json",
            "https://${PccHttps.APK_HOST}${PccHttps.APK_PATH_PREFIX}pocketcc-1.2.3-ab12cd34.apk.bin",
            bodyBase + "latest.json#fragment",
            bodyBase + "latest.json?_t=123&extra=1",
            bodyBase + "other/latest.json",
            bodyBase + "../main/latest.json",
            bodyBase + "%6catest.json",
            bodyBase + "pocketcc-1.2.3-ab12cd34.apk.bin",
            bodyBase + "pocketcc-remote-1.2.3.js",
            bodyBase + "pocketcc-remote-1.2.3-ab12cd34.js?_t=123",
        )
        rejected.forEach { url ->
            assertThrows(url, IOException::class.java) { PccBridge.validateBodyUrl(url, true) }
        }
    }

    @Test
    fun customBodyDisablesRedirectsWithoutChangingLegacyConnections() {
        val custom = PccBridge.openBodyConnection(PccBridge.validateBodyUrl(bodyBase + "latest.json", true), 1000, true)
        try {
            assertFalse(custom.instanceFollowRedirects)
        } finally {
            custom.disconnect()
        }
        val oldUrl = "https://${PccHttps.BODY_HOST}/extension/release/anything.js?existing=1"
        val legacy = PccBridge.openBodyConnection(PccBridge.validateBodyUrl(oldUrl, false), 1000, false)
        try {
            assertEquals(java.net.HttpURLConnection.getFollowRedirects(), legacy.instanceFollowRedirects)
        } finally {
            legacy.disconnect()
        }
        assertThrows(IOException::class.java) { PccBridge.validateBodyUrl(bodyBase + "latest.json", false) }
    }

    @Test
    fun preservesLegacyBodyHost() {
        val url = "https://${PccHttps.BODY_HOST}/extension/release/manifest.json"
        assertEquals(PccHttps.BODY_HOST, PccHttps.validateUrl(url).host)
    }

    @Test
    fun acceptsOnlyFixedCustomMainApkPathsOnHangzhouHost() {
        val base = "https://${PccHttps.APK_HOST}${PccHttps.APK_PATH_PREFIX}"
        assertEquals("apk.json", PccHttps.validateUrl(base + "apk.json").path.substringAfterLast('/'))
        PccHttps.validateUrl(base + "pocketcc-1.2.3-ab12cd34.apk.bin")
        assertThrows(IOException::class.java) { PccHttps.validateUrl(base + "../apk.json") }
        assertThrows(IOException::class.java) { PccHttps.validateUrl(base + "other.bin") }
        assertThrows(IOException::class.java) { PccHttps.validateUrl(base + "apk.json?x=1") }
        assertThrows(IOException::class.java) {
            PccHttps.validateUrl("https://${PccHttps.APK_HOST}/mobile/android/dev/apk.json")
        }
    }
}
