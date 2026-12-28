import java.io.File
import java.util.Properties

fun loadFamilySigningProps(rootDir: File): Map<String, String> {
    val props = Properties()
    val propsFile = File(rootDir, "signing.properties")
    if (propsFile.exists()) {
        propsFile.inputStream().use { props.load(it) }
    }
    fun get(key: String, envKey: String, default: String = ""): String {
        return System.getenv(envKey)?.takeIf { it.isNotBlank() }
            ?: props.getProperty(key)?.takeIf { it.isNotBlank() }
            ?: default
    }
    return mapOf(
        "storeFile" to get("storeFile", "FAMILY_KEYSTORE_PATH", "../.secrets/family-release.jks"),
        "storePassword" to get("storePassword", "FAMILY_KEYSTORE_PASSWORD"),
        "keyAlias" to get("keyAlias", "FAMILY_KEY_ALIAS", "familykey"),
        "keyPassword" to get("keyPassword", "FAMILY_KEY_PASSWORD"),
    )
}

extra["familySigningProps"] = loadFamilySigningProps(rootDir)
