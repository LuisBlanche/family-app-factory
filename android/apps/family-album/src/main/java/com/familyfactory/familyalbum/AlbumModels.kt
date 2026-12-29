package com.familyfactory.familyalbum

import kotlinx.serialization.Serializable
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Serializable
data class AlbumActor(
    val actorId: String = "",
    val kind: String = "device",
    val name: String = "Famille",
    val role: String = "parent",
    val allowedGroupIds: List<String>? = null,
) {
    val isParent: Boolean get() = role == "parent"
    val canContribute: Boolean get() = role == "parent" || role == "contributor"
}

@Serializable
data class AlbumGroup(
    val id: String,
    val slug: String = "",
    val name: String,
    val emoji: String = "👪",
    val colorHex: String = "#0F766E",
    val sortOrder: Int = 0,
    val isDefault: Boolean = false,
)

@Serializable
data class AlbumMember(
    val id: String,
    val name: String,
    val relation: String = "",
    val birthDate: String = "",
    val avatarBase64: String = "",
    val notes: String = "",
    val printFrequencyMonths: Int = 0,
    val lastAlbumCreatedAtMs: Long = 0L,
    val ageYears: Int? = null,
    val ageMonths: Int? = null,
    val ageLabel: String = "",
    val daysUntilBirthday: Int? = null,
    val nextBirthdayDate: String = "",
    val turningAge: Int? = null,
    val needsPeriodicAlbum: Boolean = false,
    val nextPeriodicDueDate: String = "",
)

@Serializable
data class AlbumPhoto(
    val id: String,
    val caption: String = "",
    val takenDate: String = "",
    val takenAtMs: Long = 0L,
    val uploadedBy: String = "",
    val uploadedById: String = "",
    val groupIds: List<String> = emptyList(),
    val memberIds: List<String> = emptyList(),
    val albumIds: List<String> = emptyList(),
    val favorite: Boolean = false,
    val commentCount: Int = 0,
    val width: Int = 0,
    val height: Int = 0,
    val sizeBytes: Long = 0L,
)

@Serializable
data class AlbumCollection(
    val id: String,
    val title: String,
    val description: String = "",
    val kind: String = "manual",
    val periodStart: String = "",
    val periodEnd: String = "",
    val memberId: String = "",
    val groupIds: List<String> = emptyList(),
    val photoIds: List<String> = emptyList(),
    val coverPhotoId: String = "",
    val photoCount: Int = 0,
    val createdBy: String = "",
)

@Serializable
data class AlbumComment(
    val id: String,
    val photoId: String = "",
    val authorName: String,
    val authorId: String = "",
    val text: String,
    val createdAtMs: Long = 0L,
)

@Serializable
data class AlbumInvite(
    val id: String,
    val label: String,
    val guestName: String = "",
    val role: String = "viewer",
    val groupIds: List<String> = emptyList(),
    val revoked: Boolean = false,
    val useCount: Int = 0,
    val createdAtMs: Long = 0L,
)

@Serializable
data class PrintProduct(
    val id: String,
    val provider: String = "prodigi",
    val sku: String = "",
    val name: String,
    val description: String = "",
    val unitPriceEur: Double = 0.0,
    val shippingEstimateEur: Double = 0.0,
)

@Serializable
data class PrintConfig(
    val prodigiConfigured: Boolean = false,
    val prodigiEnv: String = "sandbox",
    val cheerzUrl: String = "https://www.cheerz.com/fr",
    val products: List<PrintProduct> = emptyList(),
)

@Serializable
data class PrintAddress(
    val line1: String,
    val line2: String = "",
    val postalOrZipCode: String,
    val townOrCity: String,
    val countryCode: String = "FR",
)

@Serializable
data class PrintRecipient(
    val name: String,
    val email: String = "",
    val address: PrintAddress,
)

@Serializable
data class PrintOrder(
    val id: String,
    val albumId: String = "",
    val title: String,
    val provider: String = "prodigi",
    val mode: String = "demo",
    val productId: String = "",
    val sku: String = "",
    val copies: Int = 1,
    val photoCount: Int = 0,
    val status: String = "",
    val prodigiOrderId: String = "",
    val estimatedTotalEur: Double = 0.0,
    val currency: String = "EUR",
    val trackingUrl: String = "",
    val message: String = "",
    val createdAtMs: Long = 0L,
)

@Serializable
data class PrintQuoteResponse(
    val mode: String = "demo",
    val photoCount: Int = 0,
    val copies: Int = 1,
    val itemsTotalEur: Double = 0.0,
    val shippingEur: Double = 0.0,
    val totalEur: Double = 0.0,
    val currency: String = "EUR",
    val note: String = "",
)

@Serializable
data class AlbumBootstrapResponse(
    val actor: AlbumActor = AlbumActor(),
    val groups: List<AlbumGroup> = emptyList(),
    val members: List<AlbumMember> = emptyList(),
    val albums: List<AlbumCollection> = emptyList(),
    val birthdayAlerts: List<AlbumMember> = emptyList(),
    val periodicAlbumAlerts: List<AlbumMember> = emptyList(),
    val printConfig: PrintConfig = PrintConfig(),
)

@Serializable
data class AlbumPhotosResponse(val photos: List<AlbumPhoto> = emptyList())

@Serializable
data class AlbumPhotoResponse(val photo: AlbumPhoto)

@Serializable
data class AlbumCommentsResponse(val comments: List<AlbumComment> = emptyList())

@Serializable
data class AlbumCommentResponse(val comment: AlbumComment)

@Serializable
data class AlbumGroupResponse(val group: AlbumGroup)

@Serializable
data class AlbumMemberResponse(val member: AlbumMember)

@Serializable
data class AlbumCollectionResponse(val album: AlbumCollection)

@Serializable
data class AlbumInvitesResponse(val invites: List<AlbumInvite> = emptyList())

@Serializable
data class AlbumCreateInviteResponse(
    val invite: AlbumInvite,
    val inviteUrl: String = "",
    val qrDataUrl: String = "",
)

@Serializable
data class AlbumPrintOrdersResponse(
    val orders: List<PrintOrder> = emptyList(),
    val printConfig: PrintConfig = PrintConfig(),
)

@Serializable
data class AlbumPrintOrderResponse(val order: PrintOrder)

@Serializable
data class UploadPhotoRequest(
    val imageBase64: String,
    val thumbBase64: String,
    val caption: String = "",
    val takenDate: String = "",
    val groupIds: List<String> = emptyList(),
    val memberIds: List<String> = emptyList(),
    val albumIds: List<String> = emptyList(),
    val width: Int = 0,
    val height: Int = 0,
)

@Serializable
data class UpdatePhotoRequest(
    val caption: String? = null,
    val takenDate: String? = null,
    val groupIds: List<String>? = null,
    val memberIds: List<String>? = null,
    val favorite: Boolean? = null,
)

@Serializable
data class CreateAlbumRequest(
    val autoMode: String = "manual",
    val title: String,
    val description: String = "",
    val memberId: String = "",
    val periodStart: String = "",
    val periodEnd: String = "",
    val groupIds: List<String> = emptyList(),
    val photoIds: List<String> = emptyList(),
)

@Serializable
data class UpdateAlbumRequest(
    val addPhotoIds: List<String>? = null,
    val title: String? = null,
    val description: String? = null,
)

@Serializable
data class CreateMemberRequest(
    val name: String,
    val relation: String = "",
    val birthDate: String = "",
    val printFrequencyMonths: Int = 0,
    val notes: String = "",
    val avatarBase64: String = "",
)

@Serializable
data class CreateGroupRequest(
    val name: String,
    val emoji: String = "🎉",
    val colorHex: String = "#0F766E",
)

@Serializable
data class CreateInviteRequest(
    val label: String,
    val guestName: String = "",
    val role: String = "viewer",
    val groupIds: List<String> = emptyList(),
)

@Serializable
data class CreatePrintOrderRequest(
    val albumId: String = "",
    val photoIds: List<String> = emptyList(),
    val productId: String = "prints_10x15",
    val copies: Int = 1,
    val shippingMethod: String = "Budget",
    val recipient: PrintRecipient? = null,
)

@Serializable
data class PrintQuoteRequest(
    val productId: String,
    val photoCount: Int,
    val copies: Int = 1,
    val shippingMethod: String = "Budget",
    val countryCode: String = "FR",
)

fun formatIsoDateFr(iso: String): String {
    if (iso.isBlank()) return ""
    return runCatching {
        val inFmt = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT)
        val outFmt = SimpleDateFormat("d MMM yyyy", Locale.FRENCH)
        val date = inFmt.parse(iso) ?: return iso
        outFmt.format(date)
    }.getOrDefault(iso)
}

fun formatTimestampFr(epochMs: Long): String {
    if (epochMs <= 0L) return "À l’instant"
    return SimpleDateFormat("d MMM, HH:mm", Locale.FRENCH).format(Date(epochMs))
}

fun todayIsoDate(): String = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(Date())

fun sanitizeFolderSegment(raw: String, fallback: String = "Selection"): String {
    val cleaned = raw.replace(Regex("[^a-zA-Z0-9_-]+"), "_").trim('_').take(40)
    return cleaned.ifBlank { fallback }
}
