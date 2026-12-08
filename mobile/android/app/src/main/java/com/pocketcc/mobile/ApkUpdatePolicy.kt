package com.pocketcc.mobile

/** APK 在线升级判据；所有分支固定共用 custom-main 摘要通道。 */
object ApkUpdatePolicy {
    const val CHANNEL = "custom-main"

    /** 发布身份始终绑定版本号与 APK 摘要。 */
    fun identity(channel: String, version: String, sha256: String): String =
        "$channel:$version@${sha8(sha256)}"

    /** sha256 前 8 位（小写）。 */
    fun sha8(sha256: String): String = sha256.trim().lowercase().take(8)

    /**
     * 三段式版本号 → Android versionCode（MAJOR*10000 + MINOR*100 + PATCH）。
     * 每段必须 0–99；允许 1–3 段，缺省段按 0 计。
     */
    fun versionCodeOf(version: String): Int? {
        val parts = version.trim().split('.')
        if (parts.size > 3) return null
        val nums = mutableListOf<Int>()
        for (part in parts) {
            val n = part.toIntOrNull() ?: return null
            if (n !in 0..99) return null
            nums += n
        }
        return nums[0] * 10000 + (nums.getOrNull(1) ?: 0) * 100 + (nums.getOrNull(2) ?: 0)
    }

    /** 清单发布件名固定绑定完整内容摘要。 */
    fun expectedApkName(channel: String, version: String, sha256: String): String =
        "pocketcc-$version-${sha8(sha256)}.apk.bin"

    /** 更高 versionCode 或同号不同摘要视为更新；降级一律拒绝。 */
    fun shouldUpdate(installedCode: Int, installedSha: String?, remote: ApkManifest): Boolean {
        if (remote.versionCode < installedCode) return false
        if (remote.versionCode > installedCode) return true
        val local = installedSha?.trim()?.lowercase().orEmpty()
        if (local.isEmpty()) return false
        return local != remote.sha256.lowercase()
    }
}
