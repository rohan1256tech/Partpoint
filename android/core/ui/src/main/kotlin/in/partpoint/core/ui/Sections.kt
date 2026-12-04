package `in`.partpoint.core.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/*
 * Building blocks for detail screens (order, job, earnings) so every app shares one look:
 * a dark status hero on top, then white section cards with icon rows.
 */

/**
 * The dark header of a detail screen: what this is, where it stands, and a segmented progress bar.
 * [progress] is (done steps, total steps); null hides the bar (e.g. cancelled).
 */
@Composable
fun StatusHero(
    eyebrow: String,
    title: String,
    subtitle: String? = null,
    statusLabel: String? = null,
    progress: Pair<Int, Int>? = null,
    modifier: Modifier = Modifier,
    trailing: (@Composable () -> Unit)? = null,
) {
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(BrandGradient)) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    eyebrow.uppercase(),
                    style = MaterialTheme.typography.labelMedium,
                    color = Color.White.copy(alpha = 0.65f),
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                statusLabel?.let {
                    Surface(shape = RoundedCornerShape(50), color = BrandColors.Yellow) {
                        Text(
                            it,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = BrandColors.Ink,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                        )
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = Color.White)
                    subtitle?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.75f)) }
                }
                trailing?.invoke()
            }
            progress?.let { (done, total) ->
                Spacer(Modifier.height(6.dp))
                StepProgress(done, total, track = Color.White.copy(alpha = 0.18f))
            }
        }
    }
}

/** A segmented progress bar: [done] of [total] segments filled. */
@Composable
fun StepProgress(done: Int, total: Int, modifier: Modifier = Modifier, fill: Color = BrandColors.Yellow, track: Color = MaterialTheme.colorScheme.outlineVariant) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        repeat(total) { i ->
            Box(Modifier.weight(1f).height(5.dp).clip(RoundedCornerShape(50)).background(if (i < done) fill else track))
        }
    }
}

/** A white card with an optional titled header; the body is laid out in a column. */
@Composable
fun SectionCard(
    modifier: Modifier = Modifier,
    title: String? = null,
    icon: ImageVector? = null,
    action: (@Composable () -> Unit)? = null,
    highlight: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            if (highlight) 2.dp else 1.dp,
            if (highlight) BrandColors.Yellow else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
        ),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (title != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    icon?.let {
                        Icon(it, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    action?.invoke()
                }
            }
            content()
        }
    }
}

/** A round-cornered tinted square holding an icon, used at the start of rows. */
@Composable
fun IconTile(icon: ImageVector, modifier: Modifier = Modifier, tint: Color = MaterialTheme.colorScheme.onSecondaryContainer, background: Color = MaterialTheme.colorScheme.secondaryContainer) {
    Box(modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(background), contentAlignment = Alignment.Center) {
        Icon(icon, null, tint = tint, modifier = Modifier.size(22.dp))
    }
}

/** Icon, label over value, optional detail line and trailing content (e.g. a call button). */
@Composable
fun InfoRow(icon: ImageVector, label: String, value: String, detail: String? = null, trailing: (@Composable () -> Unit)? = null) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconTile(icon)
        Column(Modifier.padding(start = 12.dp).weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        trailing?.invoke()
    }
}

/** Artwork for a part in a list: an icon picked from its name on a colour from the same name. */
@Composable
fun PartThumb(name: String, modifier: Modifier = Modifier, size: Int = 48) {
    val (bg, fg) = hueFor(name) // already tuned for dark mode
    Box(
        modifier.size(size.dp).clip(RoundedCornerShape(14.dp)).background(bg),
        contentAlignment = Alignment.Center,
    ) {
        Icon(partIcon(name), null, tint = fg, modifier = Modifier.size((size * 0.5f).dp))
    }
}

/** One line of an order: thumbnail, name, detail, amount; [extra] goes under it (e.g. rating). */
@Composable
fun ItemLine(
    name: String,
    detail: String,
    amount: String?,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    extra: (@Composable () -> Unit)? = null,
) {
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            leading?.invoke() ?: PartThumb(name)
            Column(Modifier.padding(start = 12.dp).weight(1f)) {
                Text(
                    name,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Medium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    color = if (onClick != null) MaterialTheme.colorScheme.onSurface else Color.Unspecified,
                    modifier = if (onClick != null) Modifier.clip(RoundedCornerShape(4.dp)).clickable(onClick = onClick) else Modifier,
                )
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            amount?.let { Text(it, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold) }
        }
        extra?.invoke()
    }
}



/** A label and an amount on one line of a bill. The total gets [emphasis]. */
@Composable
fun BillRow(label: String, value: String, emphasis: Boolean = false, valueColor: Color = Color.Unspecified) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            label,
            style = if (emphasis) MaterialTheme.typography.titleMedium else MaterialTheme.typography.bodyMedium,
            fontWeight = if (emphasis) FontWeight.Bold else null,
            color = if (emphasis) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        Text(
            value,
            style = if (emphasis) MaterialTheme.typography.titleLarge else MaterialTheme.typography.bodyMedium,
            fontWeight = if (emphasis) FontWeight.Bold else FontWeight.Medium,
            color = valueColor,
        )
    }
}

/** A thin divider used inside section cards. */
@Composable
fun CardDivider() = HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))

enum class Tone { Info, Success, Warning, Error }

/** A coloured message strip: what's happening or what to do next. */
@Composable
fun NoticeBanner(text: String, modifier: Modifier = Modifier, title: String? = null, tone: Tone = Tone.Info, icon: ImageVector? = null) {
    val scheme = MaterialTheme.colorScheme
    val (bg, fg) = when (tone) {
        Tone.Info -> scheme.secondaryContainer to scheme.onSecondaryContainer
        Tone.Success -> SavingGreen.copy(alpha = 0.14f) to scheme.onSurface
        Tone.Warning -> BrandColors.YellowSoft to BrandColors.Ink
        Tone.Error -> scheme.errorContainer to scheme.onErrorContainer
    }
    val glyph = icon ?: when (tone) {
        Tone.Info -> Icons.Outlined.Info
        Tone.Success -> Icons.Outlined.CheckCircle
        Tone.Warning -> Icons.Outlined.WarningAmber
        Tone.Error -> Icons.Outlined.ErrorOutline
    }
    Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(16.dp), color = bg) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.Top) {
            Icon(glyph, null, tint = if (tone == Tone.Success) SavingGreen else fg, modifier = Modifier.size(22.dp))
            Column(Modifier.padding(start = 10.dp)) {
                title?.let { Text(it, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = fg) }
                Text(text, style = MaterialTheme.typography.bodyMedium, color = fg)
            }
        }
    }
}
