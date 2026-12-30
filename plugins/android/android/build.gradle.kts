plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "io.github.n4berius.halos.android"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_1_8
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.7.0")
    implementation("androidx.appcompat:appcompat:1.6.0")
    // Reads QR codes. Apache 2.0, and nothing of it talks to anyone.
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    // Looks at halOS's alerts now and then. Apache 2.0.
    implementation("androidx.work:work-runtime:2.10.0")
    implementation(project(":tauri-android"))
}
