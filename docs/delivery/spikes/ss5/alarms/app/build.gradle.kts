plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

kotlin { jvmToolchain(17) }

android {
    namespace = "top.dudetools.spike.alarms"
    // Mirrors apps/mobile (expo-build-properties): minSdk 29, compileSdk 36, targetSdk 36.
    compileSdk = 36
    defaultConfig {
        applicationId = "top.dudetools.spike.alarms"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.0.1"
    }
    // Three permission tiers (PD-260), each its own installable app so their manifests can be compared:
    //   inexact:   POST_NOTIFICATIONS + RECEIVE_BOOT_COMPLETED only (setAndAllowWhileIdle)
    //   exact:     + SCHEDULE_EXACT_ALARM (owner-grantable in Settings)
    //   useexact:  + USE_EXACT_ALARM instead (granted at install, Play-policy restricted)
    flavorDimensions += "tier"
    productFlavors {
        create("inexact") { dimension = "tier"; applicationIdSuffix = ".inexact" }
        create("exact") { dimension = "tier"; applicationIdSuffix = ".exact" }
        create("useexact") { dimension = "tier"; applicationIdSuffix = ".useexact" }
    }
    buildTypes {
        debug { isDebuggable = true }
        release { isMinifyEnabled = false; signingConfig = signingConfigs.getByName("debug") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
// No dependencies on purpose: framework APIs only (no AndroidX, no Play services, no WorkManager).
