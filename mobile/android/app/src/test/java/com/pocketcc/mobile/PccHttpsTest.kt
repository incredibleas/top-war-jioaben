package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class PccHttpsTest {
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
