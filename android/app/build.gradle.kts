import groovy.json.JsonSlurper
import java.io.File
import java.security.KeyStore
import java.security.PrivateKey
import java.security.cert.X509Certificate

plugins { id("com.android.application"); kotlin("android") }

fun repositoryVersionName(): String {
    val manifestFile = rootProject.layout.projectDirectory.file("../package.json")
    val manifest = try {
        JsonSlurper().parseText(providers.fileContents(manifestFile).asText.get())
    } catch (_: Exception) {
        throw GradleException("Android versionName requires a readable, valid repository-root package.json.")
    }
    // Match the staging packer's version contract without running Node.
    val version = (manifest as? Map<*, *>)?.get("version") as? String
    val pattern = Regex("""(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?""")
    val match = version?.takeIf { it.length <= 64 }?.let { pattern.matchEntire(it) }
    val invalidPrereleaseNumber = Regex("0[0-9]+")
    if (match == null || match.groupValues[4].split('.').any(invalidPrereleaseNumber::matches)) {
        throw GradleException("Repository-root package.json version must be MAJOR.MINOR.PATCH with an optional SemVer prerelease (at most 64 characters; no build metadata).")
    }
    return match.value
}

fun requiredReleaseSigningEnv(name: String): String =
    providers.environmentVariable(name).orNull?.takeUnless { it.isBlank() }
        ?: throw GradleException("Android release signing requires nonblank $name.")

fun releaseKeystoreType(file: File, storePassword: String, alias: String, keyPassword: String): String {
    if (!file.isAbsolute || file.path.replace('\\', '/').startsWith("//")) {
        throw GradleException("VOIP_ANDROID_RELEASE_KEYSTORE_PATH must name an absolute local keystore file.")
    }
    val storeChars = storePassword.toCharArray()
    val keyChars = keyPassword.toCharArray()
    // Preflight expected failures before AGP can report the configured path or alias.
    val type = try {
        check(file.isFile)
        val keystore = KeyStore.getInstance(file, storeChars)
        if (keystore.getKey(alias, keyChars) is PrivateKey && keystore.getCertificate(alias) is X509Certificate) {
            keystore.type
        } else {
            null
        }
    } catch (_: Exception) {
        null
    } finally {
        storeChars.fill('\u0000')
        keyChars.fill('\u0000')
    }
    return type ?: throw GradleException("Cannot read the Android release keystore or unlock the configured private key and X.509 certificate. Verify the signing inputs.")
}

val injectedSigningProperties = listOf("store.file", "store.password", "key.alias", "key.password")
if (injectedSigningProperties.any { providers.gradleProperty("android.injected.signing.$it").isPresent }) {
    throw GradleException("Android signing overrides are not supported; use the VOIP_ANDROID_RELEASE_SIGNING environment opt-in.")
}

val releaseSigningEnabled = when (providers.environmentVariable("VOIP_ANDROID_RELEASE_SIGNING").orNull) {
    null, "0" -> false
    "1" -> true
    else -> throw GradleException("VOIP_ANDROID_RELEASE_SIGNING must be 0 or 1.")
}
if (releaseSigningEnabled) {
    if (gradle.startParameter.isConfigurationCacheRequested) {
        throw GradleException("Use --no-configuration-cache for Android release signing.")
    }
    // AGP's report includes signing metadata; do not print the environment-supplied store path or alias.
    tasks.configureEach { if (name == "signingReport") enabled = false }
}

android {
    namespace = "io.voipgw.gateway"
    compileSdk = 35
    defaultConfig {
        // Isolated native QA install: separate app data/provider authority; never replaces the working gateway.
        applicationId = if (providers.gradleProperty("uiPreview").orNull == "true") "io.voipgw.gateway.preview" else "io.voipgw.gateway"
        minSdk = 19
        targetSdk = 34
        // Increase this for each distributed update; it is independent of the display version.
        versionCode = 7
        versionName = repositoryVersionName()
        multiDexEnabled = true
    }

    val releaseSigning = if (releaseSigningEnabled) {
        signingConfigs.create("localRelease") {
            val keystore = File(requiredReleaseSigningEnv("VOIP_ANDROID_RELEASE_KEYSTORE_PATH"))
            val storeSecret = requiredReleaseSigningEnv("VOIP_ANDROID_RELEASE_KEYSTORE_PASSWORD")
            val alias = requiredReleaseSigningEnv("VOIP_ANDROID_RELEASE_KEY_ALIAS")
            val keySecret = requiredReleaseSigningEnv("VOIP_ANDROID_RELEASE_KEY_PASSWORD")

            storeType = releaseKeystoreType(keystore, storeSecret, alias, keySecret)
            storeFile = keystore
            storePassword = storeSecret
            keyAlias = alias
            keyPassword = keySecret
        }
    } else {
        null
    }
    // The default release is unsigned; it does not inherit the Android debug signing config.
    buildTypes.getByName("release").signingConfig = releaseSigning

    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation(project(":protocol"))
    implementation("com.squareup.okhttp3:okhttp:3.12.13")
    implementation("androidx.multidex:multidex:2.0.1")
    implementation("dev.rikka.shizuku:api:13.1.5")
    implementation("dev.rikka.shizuku:provider:13.1.5")
    // QR decoding only (Apache-2.0); 3.3.x is the last line that runs on Java 7 / API 19.
    implementation("com.google.zxing:core:3.3.3")
    testImplementation("junit:junit:4.13.2")
}
