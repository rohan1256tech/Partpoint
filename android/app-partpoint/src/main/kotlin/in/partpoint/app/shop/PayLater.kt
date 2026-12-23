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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import androidx.compose.ui.text.input.KeyboardType
import `in`.partpoint.app.sell.ReceivedBody
import `in`.partpoint.app.sell.paiseToText
import `in`.partpoint.app.sell.textToPaise
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.SecondaryButton
import kotlinx.coroutines.launch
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

/** Whether one shop's part of the cart can be settled later, and the days the retailer agrees to. */
@Serializable
data class PayLaterQuote(val allowed: Boolean, val dueDays: Int? = null, val reason: String? = null)

@Serializable
data class PayLaterTotals(val owedPaise: Long = 0, val duePaise: Long = 0, val overduePaise: Long = 0)

@Serializable
data class PayLaterBill(
    val orderId: String,
    val orderNumber: String,
    val retailer: RetailerRef,
    val wholesaler: WholesalerRef? = null,
    val totalPaise: Long,
    val paidPaise: Long,
    val remainingPaise: Long,
    val dueDays: Int,
    val dueAt: String? = null,
    val state: String,
)

/** What one shop agreed with this retailer (set up by the admin as a pair). */
@Serializable
data class ShopPair(
    val shop: WholesalerRef,
    val onDelivery: Boolean = false,
    val limitPaise: Long = 0,
    val availablePaise: Long = 0,
    val overduePaise: Long = 0,
    val dueDays: Int = 0,
)

/** The retailer's pairs and open bills, or (without the first two fields) a wholesaler's Settle Later orders. */
@Serializable
data class PayLaterOverview(
    val enabled: Boolean = true,
    val pairs: List<ShopPair> = emptyList(),
    val totals: PayLaterTotals = PayLaterTotals(),
    val items: List<PayLaterBill> = emptyList(),
    val hasMore: Boolean = false,
)

private fun stateLabel(state: String) = when (state) {
    "due" -> "To be settled"
    "overdue" -> "Overdue"
    "paid" -> "Settled"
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

/** Settle Later details on an order screen. */
@Composable
fun PayLaterCard(p: PayLaterStatus, note: String) {
    SectionCard(highlight = p.state == "overdue") {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Settle Later", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                StatusPill(stateLabel(p.state), stateColor(p.state))
            }
            if (p.state != "paid" && p.state != "cancelled") {
                Text("${rupees(p.remainingPaise)} left to settle. ${dueText(p.dueAt, p.dueDays)}.", style = MaterialTheme.typography.bodyMedium)
            }
            Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** One way to settle at checkout. A disabled choice explains why. */
@Composable
fun SettleChoice(title: String, hint: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = if (selected) `in`.partpoint.core.ui.BrandColors.OrangeSoft.copy(alpha = 0.45f) else scheme.surface,
        border = androidx.compose.foundation.BorderStroke(if (selected) 2.dp else 1.dp, if (selected) `in`.partpoint.core.ui.BrandColors.Orange else scheme.outlineVariant.copy(alpha = 0.7f)),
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

    suspend fun record(orderId: String, body: ReceivedBody) {
        apiCall { api.recordReceived(orderId, body) }
        reload()
    }
}

/** The retailer's paired shops and what is still to settle. */
@Composable
fun PayLaterScreen(onBack: () -> Unit, onOrder: (String) -> Unit, vm: PayLaterViewModel = hiltViewModel()) =
    PayLaterList(vm, onBack, onOrder, record = null)

/** The wholesaler's Settle Later orders. Retailers settle with them, so they record what arrives. */
@Composable
fun SellerPayLaterScreen(onBack: () -> Unit, onOrder: (String) -> Unit, vm: SellerPayLaterViewModel = hiltViewModel()) =
    PayLaterList(vm, onBack, onOrder, record = vm::record)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PayLaterList(vm: LoadingViewModel<PayLaterOverview>, onBack: () -> Unit, onOrder: (String) -> Unit, record: (suspend (String, ReceivedBody) -> Unit)?) {
    val forSeller = record != null
    var recording by remember { mutableStateOf<PayLaterBill?>(null) }
    val state by vm.state.collectAsStateWithLifecycle()
    `in`.partpoint.core.auth.push.RefreshOnOrderPush { vm.reload() }
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Settle Later") },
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
                            Text(if (forSeller) "Retailers still have to settle" else "Still to settle with your shops", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.labelLarge)
                            Text(rupees(d.totals.owedPaise), color = Color.White, style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold)
                            if (d.totals.overduePaise > 0) {
                                Text("${rupees(d.totals.overduePaise)} are overdue", color = Color(0xFFFF8A8F), style = MaterialTheme.typography.titleSmall)
                            }
                            Spacer(Modifier.height(8.dp))
                            Text(
                                when {
                                    forSeller -> "Retailers settle with you directly. Record what you receive here."
                                    !d.enabled -> "None of your shops has set up Settle Later with you yet. Ask Rabzo to pair you."
                                    d.totals.overduePaise > 0 -> "Settle your overdue orders to use Settle Later again with that shop."
                                    else -> "Choose \"Settle later\" at checkout with the shops below."
                                },
                                color = Color.White.copy(alpha = 0.85f),
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                    if (d.pairs.isNotEmpty()) {
                        item { Text("Your paired shops", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold) }
                        items(d.pairs, key = { "pair-" + it.shop.id }) { PairCard(it) }
                        item { Text("Orders", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold) }
                    }
                    if (d.items.isEmpty()) item { `in`.partpoint.core.ui.MessageState(Icons.Outlined.Schedule, "No Settle Later orders yet", if (forSeller) "Orders that retailers settle later will show here." else "Choose Settle later at checkout to order now and settle within the agreed days.") }
                    items(d.items, key = { it.orderId }) { b -> LaterBill(b, forSeller, onRecord = { recording = b }) { onOrder(b.orderId) } }
                    if (d.hasMore) {
                        item { Text("Only the first 500 orders are shown. The total above includes all of them.", style = MaterialTheme.typography.bodySmall) }
                    }
                }
            }
        }
    }
    val bill = recording
    if (bill != null && record != null) ReceivedDialog(bill, onClose = { recording = null }) { record(bill.orderId, it) }
}

/** What a paired shop allows this retailer. */
@Composable
private fun PairCard(p: ShopPair) {
    SectionCard {
        Text(p.shop.businessName, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
        if (p.onDelivery) Text("Settle on delivery is on.", style = MaterialTheme.typography.bodyMedium)
        if (p.limitPaise > 0) {
            BillRow("Settle Later limit", rupees(p.limitPaise))
            BillRow("Left to use", rupees(p.availablePaise.coerceAtLeast(0)))
            BillRow("Settle within", "${p.dueDays} days of delivery")
        }
        if (p.overduePaise > 0) Text("${rupees(p.overduePaise)} are overdue with this shop.", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
    }
}

private val HOW = listOf("cash" to "In person", "upi" to "Online", "other" to "Other")

/** The wholesaler records what a retailer settled. One key per dialog, so a retry never counts twice. */
@Composable
private fun ReceivedDialog(b: PayLaterBill, onClose: () -> Unit, save: suspend (ReceivedBody) -> Unit) {
    var amount by rememberSaveable { mutableStateOf(paiseToText(b.remainingPaise)) }
    var how by rememberSaveable { mutableStateOf(HOW.first().first) }
    var reference by rememberSaveable { mutableStateOf("") }
    val key = rememberSaveable { "android-${java.util.UUID.randomUUID()}" }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val paise = textToPaise(amount)
    val valid = paise != null && paise in 1..b.remainingPaise
    androidx.compose.material3.AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text("Money received from ${b.retailer.shopName}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    amount,
                    { t -> amount = t.filter { it.isDigit() || it == '.' }.take(11) },
                    label = { Text("Amount (₹)") }, placeholder = { Text("1650") },
                    supportingText = { Text("${rupees(b.remainingPaise)} left on ${b.orderNumber}") },
                    isError = amount.isNotEmpty() && !valid,
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    HOW.forEach { (code, label) -> FilterChip(selected = how == code, onClick = { how = code }, label = { Text(label) }) }
                }
                OutlinedTextField(reference, { reference = it.take(100) }, label = { Text("Reference (optional)") }, placeholder = { Text("Your own note") }, singleLine = true)
                `in`.partpoint.core.ui.ErrorText(error)
            }
        },
        confirmButton = {
            TextButton(enabled = valid && !busy, onClick = {
                scope.launch {
                    busy = true
                    error = null
                    try {
                        save(ReceivedBody(paise ?: return@launch, how, reference.trim().ifEmpty { null }, key))
                        onClose()
                    } catch (e: ApiException) {
                        error = e.message
                    } finally {
                        busy = false
                    }
                }
            }) { Text(if (busy) "Saving…" else "Save") }
        },
        dismissButton = { TextButton(onClick = onClose, enabled = !busy) { Text("Cancel") } },
    )
}

@Composable
private fun LaterBill(b: PayLaterBill, forSeller: Boolean, onRecord: () -> Unit, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(1.dp, if (b.state == "overdue") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (forSeller) b.retailer.shopName else b.wholesaler?.businessName ?: b.orderNumber, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                StatusPill(stateLabel(b.state), stateColor(b.state))
            }
            Text(b.orderNumber, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                if (b.remainingPaise > 0) "${rupees(b.remainingPaise)} left of ${rupees(b.totalPaise)}" else rupees(b.totalPaise),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
            )
            if (b.remainingPaise > 0) {
                Text(dueText(b.dueAt, b.dueDays), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (forSeller && b.remainingPaise > 0 && b.state in setOf("due", "overdue")) {
                SecondaryButton(onClick = onRecord, modifier = Modifier.fillMaxWidth()) { Text("Record money received") }
            }
        }
    }
}
