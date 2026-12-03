plugins {
    id("com.android.application")
}

layout.buildDirectory.set(file("${System.getProperty("java.io.tmpdir")}/drivemusic-android-build/app"))

android {
    namespace = "com.drivemusic.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.drivemusic.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 7
        versionName = "2.5.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

val syncWebAssets by tasks.registering(Copy::class) {
    from(rootProject.projectDir.parentFile) {
        include("index.html", "manifest.json", "icon.svg", "icon-192.png", "icon-512.png", "favicon.ico", "css/**", "js/**")
    }
    into(layout.projectDirectory.dir("src/main/assets/www"))
}

tasks.named("preBuild") {
    dependsOn(syncWebAssets)
}
