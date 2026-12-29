import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val signingProps = Properties().apply {
    val f = rootProject.file("signing.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun signProp(key: String, envKey: String, default: String = ""): String =
    System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: signingProps.getProperty(key)?.takeIf { it.isNotBlank() }
        ?: default

android {
    namespace = "com.familyfactory.hub"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.familyfactory.hub"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "1.2.0"
    }

    signingConfigs {
        create("familyRelease") {
            val ksPath = signProp("storeFile", "FAMILY_KEYSTORE_PATH", "../.secrets/family-release.jks")
            val ksFile = rootProject.file(ksPath)
            if (ksFile.exists()) {
                storeFile = ksFile
                storePassword = signProp("storePassword", "FAMILY_KEYSTORE_PASSWORD")
                keyAlias = signProp("keyAlias", "FAMILY_KEY_ALIAS", "familykey")
                keyPassword = signProp("keyPassword", "FAMILY_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val ksFile = rootProject.file(signProp("storeFile", "FAMILY_KEYSTORE_PATH", "../.secrets/family-release.jks"))
            signingConfig = if (ksFile.exists()) signingConfigs.getByName("familyRelease") else signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(project(":core:designsystem"))
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    implementation("com.google.zxing:core:3.5.3")
}
