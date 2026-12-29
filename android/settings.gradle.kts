pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "FamilyAppFactory"

include(":core:family-auth")
include(":core:ai-client")
include(":core:designsystem")
include(":apps:family-hub")
include(":apps:snap-helper")
include(":apps:plant-care")
include(":apps:family-album")
