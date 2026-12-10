import groovy.json.JsonSlurper
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val bodyProfile = providers.gradleProperty("pccBodyProfile").orNull
if (bodyProfile != null && bodyProfile != "custom-main") {
    throw GradleException("pccBodyProfile 只接受 custom-main")
}
val customBody = bodyProfile == "custom-main"
val customAssets = rootProject.layout.projectDirectory.dir("../out/body/custom-main/assets")
val branch = providers.exec {
    workingDir(rootProject.projectDir.resolve("../.."))
    commandLine("git", "branch", "--show-current")
}.standardOutput.asText.get().trim()
val mainApk = if (branch == "main") {
    val config = JsonSlurper().parse(File(rootProject.projectDir, "../package.json")) as Map<*, *>
    config["pccMainApk"] as Map<*, *>
} else null
if (customBody) {
    if (branch != "main") throw GradleException("custom-main 正文仅允许在 main 分支构建")
    layout.buildDirectory.set(rootProject.layout.projectDirectory.dir("../out/android/main/custom-main/gradle"))
}

// main 线上 APK 独立编号；自用正文 APK 仍读同次移动资产的版本。
val appVersionName = if (customBody) {
    val infoFile = customAssets.file("pcc/build-info.json")
    val info = providers.fileContents(infoFile).asText.orNull
        ?: throw GradleException("缺少 custom-main 移动资产，请先运行 mobile/scripts/build.mjs --body-profile=custom-main")
    val config = JsonSlurper().parseText(info) as Map<*, *>
    val body = config["body"] as? Map<*, *>
    if (body?.get("profile") != bodyProfile || body?.get("channel") != "release") {
        throw GradleException("移动资产不是 custom-main release 正文配置")
    }
    config["version"] as String
} else if (mainApk != null) {
    mainApk["version"] as String
} else {
    (JsonSlurper().parse(File(rootProject.projectDir, "../../package.json")) as Map<*, *>)["version"]
        as String
}
// versionCode = MAJOR*10000 + MINOR*100 + PATCH。
val versionParts = appVersionName.split(".").map { it.toIntOrNull() }
if (versionParts.size !in 1..3 || versionParts.any { it == null || it !in 0..99 }) {
    throw GradleException("Android 版本必须包含 1–3 个 0..99 的数字段：$appVersionName")
}
val appVersionCode = versionParts[0]!! * 10000 + (versionParts.getOrNull(1) ?: 0) * 100 + (versionParts.getOrNull(2) ?: 0)

// 三分支共用仓库外固定签名；只有 release 任务需要加载，普通 JVM 单测不接触真实密钥。
val releaseRequested = gradle.startParameter.taskNames.any {
    val task = it.substringAfterLast(':').lowercase()
    task.contains("release") || task == "build" || task == "assemble" || task == "bundle"
}
val keystorePropsFile = File(rootProject.projectDir, "../../../keys/pocketcc-mobile.properties").canonicalFile
val keystoreProps = Properties()
var releaseStoreFile: File? = null
var releaseStorePassword: String? = null
var releaseKeyPassword: String? = null
val releaseKeyAlias = "pocketcc-mobile"
if (releaseRequested) {
    if (!keystorePropsFile.isFile) {
        throw GradleException("缺少固定 release 签名配置：$keystorePropsFile")
    }
    keystorePropsFile.inputStream().use { keystoreProps.load(it) }
    fun requiredProperty(name: String): String =
        keystoreProps.getProperty(name)?.takeIf { it.isNotBlank() }
            ?: throw GradleException("release 签名配置缺少 $name：$keystorePropsFile")
    val configuredAlias = requiredProperty("keyAlias")
    if (configuredAlias != releaseKeyAlias) {
        throw GradleException("release 签名 alias 必须是 $releaseKeyAlias，实际为 $configuredAlias")
    }
    val configuredStore = File(requiredProperty("storeFile"))
    releaseStoreFile = (if (configuredStore.isAbsolute) configuredStore else File(keystorePropsFile.parentFile, configuredStore.path)).canonicalFile
    val fixedStore = File(keystorePropsFile.parentFile, "pocketcc-mobile.jks").absoluteFile
    if (releaseStoreFile != fixedStore || !fixedStore.isFile) {
        throw GradleException("release 签名必须使用固定 JKS：$fixedStore")
    }
    val storePassword = requiredProperty("storePassword")
    val keyPassword = requiredProperty("keyPassword")
    val keyStore = KeyStore.getInstance(fixedStore, storePassword.toCharArray())
    val certificate = keyStore.getCertificate(releaseKeyAlias)
        ?: throw GradleException("固定 JKS 缺少证书：$releaseKeyAlias")
    val fingerprint = MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
        .joinToString("") { "%02x".format(it) }
    if (fingerprint != "1114a3615c4995179e6c21e64f063dcb3823a2cd8666c017863834a16a3b5d4b") {
        throw GradleException("release 证书 SHA-256 与项目固定指纹不一致")
    }
    if (keyStore.getKey(releaseKeyAlias, keyPassword.toCharArray()) == null) {
        throw GradleException("固定 JKS 缺少签名私钥：$releaseKeyAlias")
    }
    releaseStorePassword = storePassword
    releaseKeyPassword = keyPassword
}

android {
    namespace = "com.pocketcc.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.incredibleas.pocketcc"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
        manifestPlaceholders["pccAppLabel"] = mainApk?.get("label") as? String ?: "@string/app_name"
        buildConfigField("boolean", "CUSTOM_BODY", customBody.toString())
    }

    if (customBody) sourceSets.getByName("main").assets.setSrcDirs(listOf(customAssets.asFile))

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    signingConfigs {
        if (releaseRequested) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (releaseRequested) signingConfig = signingConfigs.getByName("release")
        }
    }
}

androidComponents {
    beforeVariants { variant ->
        if (customBody && variant.buildType != "release") variant.enable = false
    }
}

dependencies {
    // addDocumentStartJavaScript（document_start 注入）
    implementation("androidx.webkit:webkit:1.12.1")
    // ContextCompat.startForegroundService
    implementation("androidx.core:core-ktx:1.13.1")

    // 纯 JVM 单测（凭证解析等）
    testImplementation("junit:junit:4.13.2")
}
