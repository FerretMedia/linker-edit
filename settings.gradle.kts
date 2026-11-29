// Gradle builds only the Kotlin core of the mobile apps; npm builds the rest of this repo.
pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        mavenCentral()
    }
}

rootProject.name = "linker-edit"

include(":mobile-core")
project(":mobile-core").projectDir = file("packages/mobile-core")
