import org.jetbrains.kotlin.gradle.plugin.mpp.apple.XCFramework

plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.skie)
}

kotlin {
    jvm()
    // The engine Android will use too, for the JVM tests and the live test.
    sourceSets.jvmMain.dependencies {
        implementation("io.ktor:ktor-client-okhttp:${libs.versions.ktor.get()}")
    }

    val xcframework = XCFramework("LinkerEditCore")
    listOf(iosArm64(), iosSimulatorArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "LinkerEditCore"
            xcframework.add(this)
        }
    }

    sourceSets {
        commonMain.dependencies {
            implementation(libs.kotlinx.serialization.json)
            implementation(libs.ktor.client.core)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.kotlinx.coroutines.test)
            implementation(libs.ktor.client.mock)
        }
        iosMain.dependencies {
            implementation(libs.ktor.client.darwin)
        }
    }
}

// SKIE's analytics would send Touchlab the machine, git statistics and build settings of every link.
skie {
    analytics {
        enabled = false
    }
}
