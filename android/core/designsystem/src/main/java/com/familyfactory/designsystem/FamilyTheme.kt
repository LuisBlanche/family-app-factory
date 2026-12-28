package com.familyfactory.designsystem

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val DefaultAccent = Color(0xFF0F766E)
val WarmBackground = Color(0xFFF6F7FB)
val CautionBg = Color(0xFFFEF3C7)
val CautionFg = Color(0xFF92400E)

fun parseHexColor(hex: String, fallback: Color = DefaultAccent): Color {
    return runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(fallback)
}

@Composable
fun FamilyTheme(
    accentColor: Color = DefaultAccent,
    darkTheme: Boolean = false,
    content: @Composable () -> Unit,
) {
    val colors = if (darkTheme) {
        darkColorScheme(primary = accentColor, onPrimary = Color.White)
    } else {
        lightColorScheme(
            primary = accentColor,
            onPrimary = Color.White,
            background = WarmBackground,
            surface = Color.White,
            surfaceVariant = Color(0xFFE9EDF5),
        )
    }

    val type = Typography(
        headlineSmall = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.Bold, lineHeight = 30.sp),
        titleLarge = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, lineHeight = 26.sp),
        titleMedium = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.sp),
        bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 24.sp),
        bodyMedium = TextStyle(fontSize = 15.sp, lineHeight = 22.sp),
        labelLarge = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
    )

    val shapes = Shapes(
        small = RoundedCornerShape(10.dp),
        medium = RoundedCornerShape(14.dp),
        large = RoundedCornerShape(20.dp),
    )

    MaterialTheme(
        colorScheme = colors,
        typography = type,
        shapes = shapes,
        content = content,
    )
}
