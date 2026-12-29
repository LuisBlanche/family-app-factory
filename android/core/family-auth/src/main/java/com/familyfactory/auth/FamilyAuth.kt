package com.familyfactory.auth

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri

data class FamilyCredentials(
    val gatewayUrl: String,
    val deviceToken: String,
    val memberName: String,
)

object FamilyAuthContract {
    const val AUTHORITY = "com.familyfactory.hub.auth"
    const val PERMISSION = "com.familyfactory.permission.READ_FAMILY_AUTH"
    val CONTENT_URI: Uri = Uri.parse("content://$AUTHORITY/credentials")

    const val COL_GATEWAY_URL = "gateway_url"
    const val COL_DEVICE_TOKEN = "device_token"
    const val COL_MEMBER_NAME = "member_name"

    fun parsePairingUri(raw: String): FamilyCredentials? {
        return runCatching {
            val uri = Uri.parse(raw.trim())
            if (uri.scheme != "familyhub" || uri.host != "pair") return null
            val url = uri.getQueryParameter("url")?.trim()?.trimEnd('/') ?: return null
            val token = uri.getQueryParameter("token")?.trim() ?: return null
            val member = uri.getQueryParameter("member")?.trim().orEmpty().ifBlank { "Membre de la famille" }
            if (url.isBlank() || token.length < 16) return null
            FamilyCredentials(gatewayUrl = url, deviceToken = token, memberName = member)
        }.getOrNull()
    }
}

class FamilyAuthStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun save(credentials: FamilyCredentials) {
        prefs.edit()
            .putString(KEY_URL, credentials.gatewayUrl.trimEnd('/'))
            .putString(KEY_TOKEN, credentials.deviceToken)
            .putString(KEY_MEMBER, credentials.memberName)
            .apply()
    }

    fun load(): FamilyCredentials? {
        val url = prefs.getString(KEY_URL, null)?.takeIf { it.isNotBlank() } ?: return null
        val token = prefs.getString(KEY_TOKEN, null)?.takeIf { it.isNotBlank() } ?: return null
        val member = prefs.getString(KEY_MEMBER, "Membre de la famille") ?: "Membre de la famille"
        return FamilyCredentials(gatewayUrl = url, deviceToken = token, memberName = member)
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    private companion object {
        const val PREFS_NAME = "family_factory_auth"
        const val KEY_URL = "gateway_url"
        const val KEY_TOKEN = "device_token"
        const val KEY_MEMBER = "member_name"
    }
}

/**
 * Hosted inside Family Hub and protected by android:readPermission with protectionLevel="signature".
 * Only APKs signed with the exact same Family Signing Key can read paired credentials.
 */
class FamilyAuthContentProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? {
        val ctx = context ?: return null
        val creds = FamilyAuthStore(ctx).load() ?: return MatrixCursor(COLUMNS)
        return MatrixCursor(COLUMNS).apply {
            addRow(arrayOf(creds.gatewayUrl, creds.deviceToken, creds.memberName))
        }
    }

    override fun getType(uri: Uri): String = "vnd.android.cursor.item/vnd.${FamilyAuthContract.AUTHORITY}.credentials"
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    private companion object {
        val COLUMNS = arrayOf(
            FamilyAuthContract.COL_GATEWAY_URL,
            FamilyAuthContract.COL_DEVICE_TOKEN,
            FamilyAuthContract.COL_MEMBER_NAME,
        )
    }
}

/**
 * Resolves credentials automatically from Family Hub via signature-protected ContentProvider,
 * falling back to app-local storage when an app is paired standalone.
 */
class FamilyAuthClient(private val context: Context) {
    private val localStore = FamilyAuthStore(context)

    fun resolveCredentials(): FamilyCredentials? {
        readFromHubProvider()?.let { return it }
        return localStore.load()
    }

    fun readFromHubProvider(): FamilyCredentials? {
        return runCatching {
            context.contentResolver.query(
                FamilyAuthContract.CONTENT_URI,
                null,
                null,
                null,
                null,
            )?.use { cursor ->
                if (!cursor.moveToFirst()) return null
                val urlIdx = cursor.getColumnIndex(FamilyAuthContract.COL_GATEWAY_URL)
                val tokenIdx = cursor.getColumnIndex(FamilyAuthContract.COL_DEVICE_TOKEN)
                val memberIdx = cursor.getColumnIndex(FamilyAuthContract.COL_MEMBER_NAME)
                if (urlIdx < 0 || tokenIdx < 0) return null
                val url = cursor.getString(urlIdx)?.takeIf { it.isNotBlank() } ?: return null
                val token = cursor.getString(tokenIdx)?.takeIf { it.isNotBlank() } ?: return null
                val member = if (memberIdx >= 0) cursor.getString(memberIdx) ?: "Membre de la famille" else "Membre de la famille"
                FamilyCredentials(url, token, member)
            }
        }.getOrNull()
    }

    fun saveLocal(credentials: FamilyCredentials) = localStore.save(credentials)
    fun clearLocal() = localStore.clear()
}
