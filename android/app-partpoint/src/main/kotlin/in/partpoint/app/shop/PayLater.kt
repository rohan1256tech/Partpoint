package `in`.partpoint.app.shop

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.app.sell.SellerApi
import `in`.partpoint.core.ui.StatusHero
import `in`.partpoint.core.ui.SectionCard
import `in`.partpoint.core.ui.InfoRow
import `in`.partpoint.core.ui.ItemLine
import `in`.partpoint.core.ui.BillRow
import `in`.partpoint.core.ui.CardDivider
import `in`.partpoint.core.ui.NoticeBanner
import `in`.partpoint.core.ui.Tone
import `in`.partpoint.core.ui.StepProgress
import `in`.partpoint.core.ui.IconTile
import `in`.partpoint.core.ui.BrandHero
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.LoadingViewModel
import `in`.partpoint.core.ui.StatusPill
import `in`.partpoint.core.ui.dateTime
import `in`.partpoint.core.ui.rupees
import kotlinx.serialization.Serializable
import javax.inject.Inject

/** What is owed on one order. `state`: not_due (not delivered), due, overdue, paid or cancelled. */
@Serializable
data class PayLaterStatus(
    val state: String,
    val dueDays: Int,
    val dueAt: String? = null,
    val paidPaise: Long = 0,
    val remainingPaise: Long = 0,
)

/** Whether the cart can be bought with Pay Later, and the days to pay the retailer agrees to. */
@Serializable
data class PayLaterQuote(val allowed: Boolean, val dueDays: Int? = null, val reason: String? = null)

@Serializable
data class PayLaterTotals(val owedPaise: Long = 0, val duePaise: Long = 0, val overduePaise: Long = 0)

@Serializable
data class PayLaterBill(
    val orderId: String,
    val orderNumber: String,
    val retailer: RetailerRef,
    val totalPaise: Long,
    val paidPaise: Long,
    val remainingPaise: Long,
    val dueDays: Int,
    val dueAt: String? = null,
    val state: String,
)

/** The retailer's own credit, or (without the first two fields) a wholesaler's Pay Later orders. */
@Serializable
data class PayLaterOverview(
    val enabled: Boolean = true,
    val largestOrderPaise: Long = 0,
    val totals: PayLaterTotals = PayLaterTotals(),
    val items: List<PayLaterBill> = emptyList(),
    val hasMore: Boolean = false,
)

private fun stateLabel(state: String) = when (state) {
    "due" -> "To be paid"
    "overdue" -> "Overdue"
    "paid" -> "Paid"
    "cancelled" -> "Cancelled"
    else -> "Not delivered yet"
}

private fun stateColor(state: String) = when (state) {
    "due" -> Color(0xFF2F5FD0)
    "overdue" -> Color(0xFFC0262D)
    "paid" -> Color(0xFF13804F)
    else -> Color(0xFF6B7280)
}

private fun dueText(dueAt: String?, dueDays: Int) =
    if (dueAt != null) "Due ${dateTime(dueAt)}" else "Due $dueDays days after delivery"

/** Pay Later details on an order screen. */
@Composable
fun PayLaterCard(p: PayLaterStatus, note: String) {
    SectionCard(highlight = p.state == "overdue") {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Pay Later", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                StatusPill(stateLabel(p.state), stateColor(p.state))
            }
            if (p.state != "paid" && p.state != "cancelled") {
                Text("${rupees(p.remainingPaise)} left to pay. ${dueText(p.dueAt, p.dueDays)}.", style = MaterialTheme.typography.bodyMedium)
            }
            Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** One way to pay at checkout. A disabled choice explains why. */
@Composable
fun PaymentChoice(title: String, hint: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = if (selected) `in`.partpoint.core.ui.BrandColors.YellowSoft.copy(alpha = 0.45f) else scheme.surface,
        border = androidx.compose.foundation.BorderStroke(if (selected) 2.dp else 1.dp, if (selected) `in`.partpoint.core.ui.BrandColors.Yellow else scheme.outlineVariant.copy(alpha = 0.7f)),
        modifier = Modifier.fillMaxWidth().selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
    ) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            RadioButton(selected = selected, enabled = enabled, onClick = null)
            Column(Modifier.padding(start = 8.dp)) {
                Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = if (enabled) scheme.onSurface else scheme.onSurfaceVariant)
                Text(hint, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
            }
        }
    }
}

@HiltViewModel
class PayLaterViewModel @Inject constructor(private val api: ShopApi) : LoadingViewModel<PayLaterOverview>() {
    init {
        reload()
    }

    override suspend fun fetch() = api.payLater()
}

@HiltViewModel
class SellerPayLaterViewModel @Inject constructor(private val api: SellerApi) : LoadingViewModel<PayLaterOverview>() {
    init {
        reload()
    }

    override suspend fun fetch() = api.payLater("all")
}

/** The retailer's credit and bills. */
@Composable
fun PayLaterScreen(onBack: () -> Unit, onOrder: (String) -> Unit, vm: PayLaterViewModel = hiltViewModel()) =
    PayLaterList(vm, onBack, onOrder, forSeller = false)

/** The wholesaler's Pay Later orders. Retailers pay Sakshay Connect, so this is read-only. */
@Composable
fun SellerPayLaterScreen(onBack: () -> Unit, onOrder: (String) -> Unit, vm: SellerPayLaterViewModel = hiltViewModel()) =
    PayLaterList(vm, onBack, onOrder, forSeller = true)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PayLaterList(vm: LoadingViewModel<PayLaterOverview>, onBack: () -> Unit, onOrder: (String) -> Unit, forSeller: Boolean) {
    val state by vm.state.collectAsStateWithLifecycle()
    `in`.partpoint.core.auth.push.RefreshOnOrderPush { vm.reload() }
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (forSeller) "Pay Later orders" else "Pay Later") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                val d = s.data
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    item {
                        BrandHero {
                            Text(if (forSeller) "Retailers still owe" else "You owe Sakshay Connect", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.labelLarge)
                            Text(rupees(d.totals.owedPaise), color = Color.White, style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold)
                            if (d.totals.overduePaise > 0) {
                                Text("${rupees(d.totals.overduePaise)} is overdue", color = Color(0xFFFF8A8F), style = MaterialTheme.typography.titleSmall)
                            }
                            Spacer(Modifier.height(8.dp))
                            Text(
                                when {
                                    forSeller -> "Retailers pay Sakshay Connect, not you. Your payouts are in Earnings."
                                    !d.enabled -> "Pay Later is not set up for new orders. Contact Sakshay Connect."
                                    d.totals.overduePaise > 0 -> "Pay your overdue bills to use Pay Later again."
                                    else -> "You can place one Pay Later order of up to ${rupees(d.largestOrderPaise)}."
                                },
                                color = Color.White.copy(alpha = 0.85f),
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                    if (d.items.isEmpty()) item { `in`.partpoint.core.ui.MessageState(Icons.Outlined.Schedule, "No Pay Later orders yet", if (forSeller) "Orders that retailers pay for later will show here." else "Choose Pay later at checkout to buy now and pay within the agreed days.") }
                    items(d.items, key = { it.orderId }) { b -> BillRow(b, forSeller) { onOrder(b.orderId) } }
                    if (d.hasMore) {
                        item { Text("Only the first 500 orders are shown. The total above includes all of them.", style = MaterialTheme.typography.bodySmall) }
                    }
                }
            }
        }
    }
}

@Composable
private fun BillRow(b: PayLaterBill, forSeller: Boolean, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, if (b.state == "overdue") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (forSeller) b.retailer.shopName else b.orderNumber, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                StatusPill(stateLabel(b.state), stateColor(b.state))
            }
            if (forSeller) Text(b.orderNumber, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                if (b.remainingPaise > 0) "${rupees(b.remainingPaise)} left of ${rupees(b.totalPaise)}" else rupees(b.totalPaise),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
            )
            if (b.remainingPaise > 0) {
                Text(dueText(b.dueAt, b.dueDays), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}
