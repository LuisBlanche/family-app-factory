package com.familyfactory.familyalbum

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import com.familyfactory.aiclient.FamilyGatewayClient
import com.familyfactory.auth.FamilyCredentials
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URLEncoder

@Serializable
private data class AlbumErrorBody(val error: String = "")

@Serializable
private data class CommentBody(val text: String)

class AlbumApiClient(
    private val http: OkHttpClient = FamilyGatewayClient.defaultHttpClient(),
) {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; explicitNulls = false }
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()
    private val thumbCache = object : LruCache<String, Bitmap>(24 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount / 1024
    }

    private fun base(creds: FamilyCredentials) = creds.gatewayUrl.trimEnd('/')

    private fun reqBuilder(creds: FamilyCredentials, path: String): Request.Builder =
        Request.Builder()
            .url("${base(creds)}$path")
            .header("Authorization", "Bearer ${creds.deviceToken}")

    private inline fun <reified T> executeJson(request: Request): T {
        http.newCall(request).execute().use { res ->
            val raw = res.body?.string().orEmpty()
            if (!res.isSuccessful) {
                val msg = runCatching { json.decodeFromString<AlbumErrorBody>(raw).error }
                    .getOrNull()?.takeIf { it.isNotBlank() }
                    ?: when (res.code) {
                        401 -> "Association expirée. Scannez un nouveau QR code dans Family Hub."
                        403 -> "Accès refusé pour cet appareil."
                        else -> "Erreur serveur (${res.code})."
                    }
                throw IOException(msg)
            }
            return json.decodeFromString(raw)
        }
    }

    private fun executeOk(request: Request) {
        http.newCall(request).execute().use { res ->
            if (!res.isSuccessful) {
                val raw = res.body?.string().orEmpty()
                val msg = runCatching { json.decodeFromString<AlbumErrorBody>(raw).error }
                    .getOrNull()?.takeIf { it.isNotBlank() } ?: "Erreur serveur (${res.code})."
                throw IOException(msg)
            }
        }
    }

    suspend fun bootstrap(creds: FamilyCredentials): Result<AlbumBootstrapResponse> = withContext(Dispatchers.IO) {
        runCatching { executeJson(reqBuilder(creds, "/v1/album/bootstrap").get().build()) }
    }

    suspend fun listPhotos(
        creds: FamilyCredentials,
        groupId: String = "",
        memberId: String = "",
        albumId: String = "",
        favoriteOnly: Boolean = false,
    ): Result<List<AlbumPhoto>> = withContext(Dispatchers.IO) {
        runCatching {
            val params = buildList {
                if (groupId.isNotBlank()) add("groupId=${URLEncoder.encode(groupId, "UTF-8")}")
                if (memberId.isNotBlank()) add("memberId=${URLEncoder.encode(memberId, "UTF-8")}")
                if (albumId.isNotBlank()) add("albumId=${URLEncoder.encode(albumId, "UTF-8")}")
                if (favoriteOnly) add("favorite=true")
            }
            val qs = if (params.isEmpty()) "" else "?${params.joinToString("&")}"
            executeJson<AlbumPhotosResponse>(reqBuilder(creds, "/v1/album/photos$qs").get().build()).photos
        }
    }

    suspend fun uploadPhoto(creds: FamilyCredentials, body: UploadPhotoRequest): Result<AlbumPhoto> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/photos")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumPhotoResponse>(req).photo
            }
        }

    suspend fun updatePhoto(
        creds: FamilyCredentials,
        photoId: String,
        body: UpdatePhotoRequest,
    ): Result<AlbumPhoto> = withContext(Dispatchers.IO) {
        runCatching {
            val req = reqBuilder(creds, "/v1/album/photos/$photoId")
                .patch(json.encodeToString(body).toRequestBody(jsonMedia))
                .build()
            executeJson<AlbumPhotoResponse>(req).photo
        }
    }

    suspend fun deletePhoto(creds: FamilyCredentials, photoId: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeOk(reqBuilder(creds, "/v1/album/photos/$photoId").delete().build())
                thumbCache.remove("thumb:$photoId")
                Unit
            }
        }

    suspend fun loadBitmap(
        creds: FamilyCredentials,
        photoId: String,
        variant: String = "thumb",
    ): Bitmap? = withContext(Dispatchers.IO) {
        val cacheKey = "$variant:$photoId"
        if (variant == "thumb") {
            thumbCache.get(cacheKey)?.let { return@withContext it }
        }
        runCatching {
            val req = reqBuilder(creds, "/v1/album/photos/$photoId/$variant").get().build()
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@use null
                val bytes = res.body?.bytes() ?: return@use null
                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@use null
                if (variant == "thumb") thumbCache.put(cacheKey, bmp)
                bmp
            }
        }.getOrNull()
    }

    suspend fun downloadOriginalBytes(creds: FamilyCredentials, photoId: String): Result<ByteArray> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/photos/$photoId/download").get().build()
                http.newCall(req).execute().use { res ->
                    if (!res.isSuccessful) throw IOException("Téléchargement impossible (${res.code}).")
                    res.body?.bytes() ?: throw IOException("Image vide.")
                }
            }
        }

    suspend fun listComments(creds: FamilyCredentials, photoId: String): Result<List<AlbumComment>> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeJson<AlbumCommentsResponse>(
                    reqBuilder(creds, "/v1/album/photos/$photoId/comments").get().build()
                ).comments
            }
        }

    suspend fun addComment(creds: FamilyCredentials, photoId: String, text: String): Result<AlbumComment> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/photos/$photoId/comments")
                    .post(json.encodeToString(CommentBody(text)).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumCommentResponse>(req).comment
            }
        }

    suspend fun deleteComment(creds: FamilyCredentials, photoId: String, commentId: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeOk(reqBuilder(creds, "/v1/album/photos/$photoId/comments/$commentId").delete().build())
            }
        }

    suspend fun createAlbum(creds: FamilyCredentials, body: CreateAlbumRequest): Result<AlbumCollection> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/albums")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumCollectionResponse>(req).album
            }
        }

    suspend fun updateAlbum(creds: FamilyCredentials, albumId: String, body: UpdateAlbumRequest): Result<AlbumCollection> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/albums/$albumId")
                    .patch(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumCollectionResponse>(req).album
            }
        }

    suspend fun deleteAlbum(creds: FamilyCredentials, albumId: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeOk(reqBuilder(creds, "/v1/album/albums/$albumId").delete().build())
            }
        }

    suspend fun createMember(creds: FamilyCredentials, body: CreateMemberRequest): Result<AlbumMember> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/members")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumMemberResponse>(req).member
            }
        }

    suspend fun updateMember(creds: FamilyCredentials, memberId: String, body: CreateMemberRequest): Result<AlbumMember> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/members/$memberId")
                    .patch(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumMemberResponse>(req).member
            }
        }

    suspend fun deleteMember(creds: FamilyCredentials, memberId: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeOk(reqBuilder(creds, "/v1/album/members/$memberId").delete().build())
            }
        }

    suspend fun createGroup(creds: FamilyCredentials, body: CreateGroupRequest): Result<AlbumGroup> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/groups")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumGroupResponse>(req).group
            }
        }

    suspend fun listInvites(creds: FamilyCredentials): Result<List<AlbumInvite>> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeJson<AlbumInvitesResponse>(reqBuilder(creds, "/v1/album/invites").get().build()).invites
            }
        }

    suspend fun createInvite(creds: FamilyCredentials, body: CreateInviteRequest): Result<AlbumCreateInviteResponse> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/invites")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson(req)
            }
        }

    suspend fun revokeInvite(creds: FamilyCredentials, inviteId: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeOk(reqBuilder(creds, "/v1/album/invites/$inviteId/revoke").post("{}".toRequestBody(jsonMedia)).build())
            }
        }

    suspend fun listPrintOrders(creds: FamilyCredentials): Result<AlbumPrintOrdersResponse> =
        withContext(Dispatchers.IO) {
            runCatching {
                executeJson(reqBuilder(creds, "/v1/album/print-orders").get().build())
            }
        }

    suspend fun quotePrintOrder(creds: FamilyCredentials, body: PrintQuoteRequest): Result<PrintQuoteResponse> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/print-orders/quote")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson(req)
            }
        }

    suspend fun createPrintOrder(creds: FamilyCredentials, body: CreatePrintOrderRequest): Result<PrintOrder> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/print-orders")
                    .post(json.encodeToString(body).toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumPrintOrderResponse>(req).order
            }
        }

    suspend fun syncPrintOrder(creds: FamilyCredentials, orderId: String): Result<PrintOrder> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = reqBuilder(creds, "/v1/album/print-orders/$orderId/sync")
                    .post("{}".toRequestBody(jsonMedia))
                    .build()
                executeJson<AlbumPrintOrderResponse>(req).order
            }
        }
}
