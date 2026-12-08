package com.pocketcc.mobile

import org.json.JSONObject
import java.io.IOException

/**
 * APK 更新清单（固定 custom-main 目录下 apk.json）的模型与校验。
 *
 * 通道必须严格为 custom-main，versionCode 必须与版本号自洽，发布件名必须采用
 * pocketcc-<ver>-<sha8>.apk.bin 并与完整 sha256 绑定。
 *
 * 任一条不满足整份清单拒收，不做「猜一个」的兼容。
 */
data class ApkManifest(
    val channel: String,
    val version: String,
    val versionCode: Int,
    val apk: String,
    val sha256: String,
    val size: Long,
    val notes: String = "",
    val publishedAt: String = "",
) {
    /**
     * 校验字段自洽性。
     * @param expectedChannel 构建期注入的通道（dev 不会走到这里）
     * @return this，便于链式调用
     * @throws IOException 任一字段不合法
     */
    fun validate(expectedChannel: String): ApkManifest {
        if (expectedChannel != ApkUpdatePolicy.CHANNEL || channel != ApkUpdatePolicy.CHANNEL) {
            throw IOException("清单通道不符：$channel")
        }
        val code = ApkUpdatePolicy.versionCodeOf(version) ?: throw IOException("版本号非法：$version")
        if (versionCode != code) throw IOException("versionCode 与版本号不符")
        if (!SHA256_RE.matches(sha256)) throw IOException("sha256 非法")
        if (size <= 0 || size > MAX_APK_BYTES) throw IOException("安装包大小非法")
        val expectedName = ApkUpdatePolicy.expectedApkName(channel, version, sha256)
        if (apk != expectedName) throw IOException("发布件名不符：$apk")
        return this
    }

    companion object {
        /** APK 体积上限；正常发布件远小于此，超限视为清单异常。 */
        const val MAX_APK_BYTES = 128L * 1024 * 1024

        private val SHA256_RE = Regex("^[0-9a-f]{64}$")

        /**
         * 解析清单 JSON（只做字段读取，校验交给 [validate]）。
         * @param text 清单正文
         * @return 未校验的模型
         * @throws IOException 不是合法 JSON
         */
        fun parse(text: String): ApkManifest {
            val obj = try {
                JSONObject(text)
            } catch (e: Exception) {
                throw IOException("清单不是合法 JSON")
            }
            return ApkManifest(
                channel = obj.optString("channel").trim(),
                version = obj.optString("version").trim(),
                versionCode = obj.optInt("versionCode", 0),
                apk = obj.optString("apk").trim(),
                sha256 = obj.optString("sha256").trim().lowercase(),
                size = obj.optLong("size", 0),
                notes = obj.optString("notes"),
                publishedAt = obj.optString("publishedAt"),
            )
        }
    }
}
