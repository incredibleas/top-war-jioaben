package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class ApkManifestTest {
    private val sha = "ab12cd34" + "0".repeat(56)

    private fun manifest(
        channel: String = ApkUpdatePolicy.CHANNEL,
        apk: String = "pocketcc-1.0.2-ab12cd34.apk.bin",
        versionCode: Int = 10002,
        sha256: String = sha,
        size: Long = 18_000_000L,
    ) = ApkManifest(channel, "1.0.2", versionCode, apk, sha256, size)

    @Test
    fun validCustomMainPasses() {
        assertEquals(ApkUpdatePolicy.CHANNEL, manifest().validate(ApkUpdatePolicy.CHANNEL).channel)
    }

    @Test
    fun anyOtherChannelIsRejected() {
        assertThrows(IOException::class.java) { manifest(channel = "release").validate("release") }
        assertThrows(IOException::class.java) { manifest().validate("dev") }
    }

    @Test
    fun versionDigestSizeAndNameMustBeSelfConsistent() {
        assertThrows(IOException::class.java) { manifest(versionCode = 10003).validate(ApkUpdatePolicy.CHANNEL) }
        assertThrows(IOException::class.java) { manifest(sha256 = "abc").validate(ApkUpdatePolicy.CHANNEL) }
        assertThrows(IOException::class.java) { manifest(size = 0).validate(ApkUpdatePolicy.CHANNEL) }
        assertThrows(IOException::class.java) {
            manifest(apk = "pocketcc-1.0.2.apk.bin").validate(ApkUpdatePolicy.CHANNEL)
        }
        assertThrows(IOException::class.java) {
            manifest(apk = "pocketcc-1.0.2-deadbeef.apk.bin").validate(ApkUpdatePolicy.CHANNEL)
        }
    }
}
