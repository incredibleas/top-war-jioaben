package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkUpdatePolicyTest {
    private val shaA = "aa".repeat(32)
    private val shaB = "bb".repeat(32)

    private fun remote(version: String, code: Int, sha: String) = ApkManifest(
        channel = ApkUpdatePolicy.CHANNEL,
        version = version,
        versionCode = code,
        apk = ApkUpdatePolicy.expectedApkName(ApkUpdatePolicy.CHANNEL, version, sha),
        sha256 = sha,
        size = 18_000_000L,
    )

    @Test
    fun higherVersionCodeUpdatesAndLowerNeverInstalls() {
        assertTrue(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("1.0.2", 10002, shaB)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10002, shaA, remote("1.0.1", 10001, shaB)))
    }

    @Test
    fun sameVersionUsesDigest() {
        assertTrue(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("1.0.1", 10001, shaB)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("1.0.1", 10001, shaA)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, null, remote("1.0.1", 10001, shaB)))
    }

    @Test
    fun identityAndNameAlwaysCarryDigest() {
        assertEquals("custom-main:1.0.1@aaaaaaaa", ApkUpdatePolicy.identity(ApkUpdatePolicy.CHANNEL, "1.0.1", shaA))
        assertEquals(
            "pocketcc-1.0.1-aaaaaaaa.apk.bin",
            ApkUpdatePolicy.expectedApkName(ApkUpdatePolicy.CHANNEL, "1.0.1", shaA),
        )
    }

    @Test
    fun versionCodeMatchesThreeSegmentFormula() {
        assertEquals(10001, ApkUpdatePolicy.versionCodeOf("1.0.1"))
        assertEquals(10300, ApkUpdatePolicy.versionCodeOf("1.03"))
        assertEquals(10200, ApkUpdatePolicy.versionCodeOf("1.2"))
        assertEquals(10000, ApkUpdatePolicy.versionCodeOf("1"))
        assertNull(ApkUpdatePolicy.versionCodeOf("1.0.100"))
        assertNull(ApkUpdatePolicy.versionCodeOf("1.2.3.4"))
        assertNull(ApkUpdatePolicy.versionCodeOf(""))
    }
}
