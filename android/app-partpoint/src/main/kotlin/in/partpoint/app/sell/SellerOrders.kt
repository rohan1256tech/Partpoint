package `in`.partpoint.app.sell

import `in`.partpoint.core.ui.itemsLabel
import `in`.partpoint.app.AtShopCard
import `in`.partpoint.app.shop.SearchField
import `in`.partpoint.app.shop.searchTerm
import androidx.compose.material.icons.outlined.Handshake
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.auth.push.NotificationPrompt
import `in`.partpoint.core.auth.push.RefreshOnOrderPush
import `in`.partpoint.core.ui.Load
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
import `in`.partpoint.core.ui.LoadingViewModel
import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Receipt
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Badge
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import `in`.partpoint.app.shop.OrderDetail
import `in`.partpoint.app.shop.OrderSummary
import `in`.partpoint.app.shop.dial
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.MessageState
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.StatusPill
import `in`.partpoint.core.ui.dateTime
import `in`.partpoint.core.ui.humanize
import `in`.partpoint.core.ui.orderStatusColor
import `in`.partpoint.core.ui.rupees
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import javax.inject.Inject

/** The seller's work queue, by what they have to do next. */
enum class SellerTab(val label: String, val scope: Set<String>) {
    NEW("New", setOf("placed", "forwarded")),
    TO_PACK("To pack", setOf("accepted")),
    READY("Ready for pickup", setOf("packed", "assigned")),
    ON_THE_WAY("On the way", setOf("picked_up", "out_for_delivery")),
    DONE("Done", setOf("delivered", "cancelled")),
}

private val NEW_ORDER = setOf("placed", "forwarded")
private val UNPACKED = NEW_ORDER + "accepted"

fun sellerStatus(status: String, cancelledBy: String? = null) = when (status) {
    "placed", "forwarded" -> "New"
    "accepted" -> "To pack"
    "packed" -> "Waiting for rider"
    "assigned" -> "Rider assigned"
    "picked_up", "out_for_delivery" -> "On the way"
    "cancelled" -> if (cancelledBy == "wholesaler") "You rejected it" else "Cancelled"
    else -> humanize(status)
}

@HiltViewModel
class SellerOrdersViewModel @Inject constructor(private val api: SellerApi) : LoadingViewModel<List<OrderSummary>>() {
    private val _counts = MutableStateFlow<Map<SellerTab, Int>>(emptyMap())
    val counts: StateFlow<Map<SellerTab, Int>> = _counts.asStateFlow()
    /** Replacement requests waiting for this shop's answer. */
    val waitingReplacements = MutableStateFlow(0)

    private val query = MutableStateFlow("")

    init {
        reload()
        @OptIn(FlowPreview::class)
        viewModelScope.launch { query.debounce(300).map(::searchTerm).distinctUntilChanged().drop(1).collect { reload() } }
    }

    fun onQuery(q: String) {
        query.value = q
    }

    /** Everything still open, however old, and the latest finished ones. */
    override suspend fun fetch(): List<OrderSummary> = coroutineScope {
        val q = searchTerm(query.value)
        val history = async { api.orders(q = q, scope = "history").items }
        val replacements = async { runCatching { api.replacements("requested").items.size }.getOrDefault(0) }
        val open = mutableListOf<OrderSummary>()
        var cursor: String? = null
        do {
            val page = api.orders(q = q, scope = "open", cursor = cursor)
            open += page.items
            cursor = page.nextCursor
        } while (cursor != null && open.size < 500)
        val all = open + history.await()
        _counts.value = SellerTab.entries.associateWith { t -> all.count { it.status in t.scope } }
        waitingReplacements.value = replacements.await()
        all.distinctBy { it.id }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerOrdersScreen(onOrder: (String) -> Unit, onReplacements: () -> Unit = {}, vm: SellerOrdersViewModel = hiltViewModel(), place: ShopPlaceViewModel = hiltViewModel()) {
    val shop by place.profile.collectAsStateWithLifecycle()
    val askPlace by place.ask.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    val state by vm.state.collectAsStateWithLifecycle()
    val counts by vm.counts.collectAsStateWithLifecycle()
    val waitingReplacements by vm.waitingReplacements.collectAsStateWithLifecycle()
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    var tab by rememberSaveable { mutableStateOf(SellerTab.NEW) }
    LaunchedEffect(Unit) { vm.onQuery(text); vm.reload() }
    RefreshOnOrderPush { vm.reload() }

    Scaffold(topBar = { TopAppBar(title = { Text("Orders") }) }) { padding ->
        Column(Modifier.padding(padding)) {
            NotificationPrompt("seller_orders", "Don't miss a new order", "Retailers are waiting once they order. Turn on notifications to hear about new orders right away.", Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            if (shop != null && shop?.location == null && askPlace) {
                AtShopCard("We save this place, so delivery partners come straight to your door.", onLocated = place::save, onSkip = place::skip, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            }
            Surface(
                onClick = onReplacements,
                shape = RoundedCornerShape(16.dp),
                color = if (waitingReplacements > 0) `in`.partpoint.core.ui.BrandColors.OrangeSoft else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            ) {
                Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.SwapHoriz, null, tint = if (waitingReplacements > 0) `in`.partpoint.core.ui.BrandColors.Ink else MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.width(10.dp))
                    Text(
                        if (waitingReplacements > 0) "$waitingReplacements replacement request${if (waitingReplacements == 1) "" else "s"} waiting for you" else "Replacement requests",
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = if (waitingReplacements > 0) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (waitingReplacements > 0) `in`.partpoint.core.ui.BrandColors.Ink else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                    Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            SearchField(text, { text = it; vm.onQuery(it) }, "Search order number, retailer or part", Modifier.padding(horizontal = 16.dp))
            PrimaryScrollableTabRow(selectedTabIndex = tab.ordinal, edgePadding = 8.dp) {
                SellerTab.entries.forEach { t ->
                    val n = counts[t] ?: 0
                    Tab(selected = tab == t, onClick = { tab = t }, text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(t.label)
                            if (n > 0 && t != SellerTab.DONE) {
                                Spacer(Modifier.width(6.dp))
                                Badge(containerColor = if (t == SellerTab.NEW) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.secondary) { Text("$n") }
                            }
                        }
                    })
                }
            }
            when (val s = state) {
                Load.Loading -> LoadingScreen()
                is Load.Failed -> ErrorState(s.message) { vm.reload() }
                is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }) {
                    val list = s.data.filter { it.status in tab.scope }
                    if (list.isEmpty()) {
                        if (searchTerm(text) != null) MessageState(Icons.Outlined.Inventory2, "Nothing matches in \"${tab.label}\"", "Look in the other tabs, or try another word.")
                        else MessageState(Icons.Outlined.Inventory2, emptyTitle(tab), emptyBody(tab))
                    } else {
                        LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxSize()) {
                            items(list, key = { it.id }) { o -> SellerOrderRow(o) { onOrder(o.id) } }
                        }
                    }
                }
            }
        }
    }
}

private fun emptyTitle(t: SellerTab) = when (t) {
    SellerTab.NEW -> "No new orders"
    SellerTab.TO_PACK -> "Nothing to pack"
    SellerTab.READY -> "Nothing waiting for pickup"
    SellerTab.ON_THE_WAY -> "Nothing on the way"
    SellerTab.DONE -> "No completed orders yet"
}

private fun emptyBody(t: SellerTab) = when (t) {
    SellerTab.NEW -> "New orders from retailers appear here. You'll get a notification too."
    SellerTab.TO_PACK -> "Orders you accept move here until you mark them packed."
    SellerTab.READY -> "Packed orders wait here until a delivery partner picks them up."
    SellerTab.ON_THE_WAY -> "Orders being delivered appear here."
    SellerTab.DONE -> "Delivered and cancelled orders are kept here."
}

@Composable
private fun SellerOrderRow(o: OrderSummary, onClick: () -> Unit) {
    // Orders waiting on the wholesaler stand out with an orange edge.
    val needsAction = o.status in UNPACKED
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = androidx.compose.foundation.BorderStroke(
            if (needsAction) 2.dp else 1.dp,
            if (needsAction) `in`.partpoint.core.ui.BrandColors.Orange else MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
        ),
    ) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            IconTile(
                Icons.Outlined.Inventory2,
                tint = orderStatusColor(o.status),
                background = orderStatusColor(o.status).copy(alpha = 0.12f),
            )
            Column(Modifier.padding(start = 12.dp).weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(o.retailer?.shopName ?: o.orderNumber, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    StatusPill(sellerStatus(o.status, o.cancelledBy), orderStatusColor(o.status))
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        itemsLabel(o.itemCount) + " · " + settleLabel(o.paymentMethod),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.weight(1f),
                    )
                    Text(rupees(o.totalPaise), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                }
                Text("${o.orderNumber} · ${dateTime(o.createdAt)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (o.status != "cancelled" && o.status != "delivered") {
                    StepProgress(sellerStep(o.status), 5, fill = orderStatusColor(o.status), modifier = Modifier.padding(top = 4.dp))
                }
            }
        }
    }
}

// ------------------------------------------------------------------------------------- detail

@HiltViewModel
class SellerOrderViewModel @Inject constructor(
    private val api: SellerApi,
    @ApplicationContext private val context: Context,
    handle: SavedStateHandle,
) : LoadingViewModel<OrderDetail>() {
    private val id: String = checkNotNull(handle["id"])
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()

    init {
        reload()
    }

    override suspend fun fetch() = api.order(id)

    fun act(onError: (String) -> Unit, call: suspend () -> OrderDetail) = viewModelScope.launch {
        _busy.value = true
        try {
            val updated = apiCall { call() }
            update { updated }
        } catch (e: ApiException) {
            onError(e.message ?: "Something went wrong")
        } finally {
            _busy.value = false
        }
    }

    fun accept(onError: (String) -> Unit) = act(onError) { api.accept(id) }
    fun pack(onError: (String) -> Unit) = act(onError) { api.pack(id) }
    fun reject(reason: String, onError: (String) -> Unit) = act(onError) { api.reject(id, RejectBody(reason)) }
    fun settled(onError: (String) -> Unit) = act(onError) { api.settled(id) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerOrderScreen(onBack: () -> Unit, vm: SellerOrderViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var rejecting by remember { mutableStateOf(false) }
    var settling by remember { mutableStateOf(false) }
    RefreshOnOrderPush { vm.reload() }
    val showError: (String) -> Unit = { msg -> scope.launch { snackbar.showSnackbar(msg) } }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text((state as? Load.Ready)?.data?.orderNumber ?: "Order") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        bottomBar = {
            val o = (state as? Load.Ready)?.data ?: return@Scaffold
            if (o.status in UNPACKED) {
                Surface(tonalElevation = 3.dp, shadowElevation = 8.dp) {
                    Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        SecondaryButton(onClick = { rejecting = true }, enabled = !busy) { Text("Reject") }
                        Box(Modifier.weight(1f)) {
                            if (o.status in NEW_ORDER) {
                                PrimaryButton("Accept order", onClick = { vm.accept(showError) }, loading = busy)
                            } else {
                                PrimaryButton("Mark as packed", onClick = { vm.pack(showError) }, loading = busy)
                            }
                        }
                    }
                }
            }
        },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = false, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                val o = s.data
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    val cancelled = o.status == "cancelled"
                    StatusHero(
                        eyebrow = "Order ${o.orderNumber}",
                        title = o.retailer?.shopName ?: "Retailer order",
                        subtitle = "Received ${dateTime(o.createdAt)} · ${itemsLabel(o.items.sumOf { it.qty })}",
                        statusLabel = sellerStatus(o.status, o.cancelledBy),
                        progress = if (cancelled) null else sellerStep(o.status) to 5,
                    )
                    o.replacementFor?.let { NoticeBanner("Free replacement for order ${it.orderNumber}. Nothing is collected. The delivery partner brings the faulty parts back to you.", title = "Replacement order", tone = Tone.Info) }
                    if (cancelled) {
                        NoticeBanner((o.cancelReason?.let { "$it. " } ?: "") + "The pieces are back in your stock.", title = if (o.cancelledBy == "wholesaler") "You rejected this order" else "Order cancelled", tone = Tone.Error)
                    } else {
                        NextStep(o)
                    }

                    SectionCard(
                        title = if (o.status in UNPACKED) "Items to pack" else "Items",
                        icon = Icons.Outlined.Inventory2,
                    ) {
                        o.items.forEachIndexed { idx, i ->
                            if (idx > 0) CardDivider()
                            ItemLine(
                                name = i.productName,
                                detail = "${i.variantName} · ${rupees(i.unitPricePaise)} each",
                                amount = rupees(i.lineTotalPaise),
                                leading = {
                                    Box(contentAlignment = Alignment.BottomEnd) {
                                        `in`.partpoint.core.ui.PartThumb(i.productName)
                                        Surface(shape = RoundedCornerShape(8.dp), color = `in`.partpoint.core.ui.BrandColors.Ink) {
                                            Text(
                                                "×${i.qty}",
                                                style = MaterialTheme.typography.labelMedium,
                                                fontWeight = FontWeight.Bold,
                                                color = `in`.partpoint.core.ui.BrandColors.Orange,
                                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                            )
                                        }
                                    }
                                },
                            )
                        }
                    }

                    SectionCard(title = "Bill", icon = Icons.Outlined.Receipt) {
                        BillRow("Items", rupees(o.subtotalPaise))
                        if (o.discountPaise > 0) BillRow("Rabzo coupon", "−" + rupees(o.discountPaise))
                        if (o.deliveryFeePaise > 0) BillRow("Delivery", rupees(o.deliveryFeePaise))
                        CardDivider()
                        BillRow("Retailer settles", rupees(o.totalPaise), emphasis = true)
                        o.commissionPaise?.takeIf { it > 0 }?.let { BillRow("Rabzo share", rupees(it)) }
                    }
                    val later = o.payLater
                    if (later != null) `in`.partpoint.app.shop.PayLaterCard(later, "The retailer settles with you. Record what you receive under Settlements.")
                    else if (!cancelled) SettleCard(o, busy) { settling = true }

                    SectionCard(title = "Delivery", icon = Icons.Outlined.LocalShipping) {
                        val a = o.address
                        InfoRow(
                            Icons.Outlined.Storefront,
                            "Deliver to" + (o.distanceKm?.let { " · ${`in`.partpoint.core.ui.distance(it)} away" } ?: ""),
                            o.retailer?.shopName ?: "Retailer",
                            detail = (listOfNotNull(a.contactName, a.line1, a.line2, a.landmark) + "${a.city} ${a.pincode}").joinToString(", "),
                        ) {
                            val phone = a.contactPhone
                            if (phone != null) {
                                androidx.compose.material3.FilledTonalIconButton(onClick = { context.dial(phone) }) {
                                    Icon(Icons.Outlined.Call, contentDescription = "Call the retailer")
                                }
                            }
                        }
                        val rider = o.deliveryPartner
                        if (rider != null) {
                            CardDivider()
                            InfoRow(
                                Icons.Outlined.LocalShipping,
                                "Pickup by",
                                rider.name,
                                detail = if (o.deliveryAccepted) "Coming to collect the parcel" else "Not confirmed yet",
                            ) {
                                if (rider.phone != null) {
                                    androidx.compose.material3.FilledTonalIconButton(onClick = { context.dial(rider.phone) }) {
                                        Icon(Icons.Outlined.Call, contentDescription = "Call ${rider.name}")
                                    }
                                }
                            }
                        } else if (o.status == "packed") {
                            Text("Waiting for a delivery partner to take the job.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }

                }
            }
        }
    }

    if (settling) {
        val total = (state as? Load.Ready)?.data?.totalPaise ?: 0
        AlertDialog(
            onDismissRequest = { settling = false },
            title = { Text("Received ${rupees(total)}?") },
            text = { Text("Confirm only when you have it. This cannot be undone.") },
            confirmButton = {
                TextButton(onClick = {
                    settling = false
                    vm.settled(showError)
                }) { Text("Yes, received") }
            },
            dismissButton = { TextButton(onClick = { settling = false }) { Text("Not yet") } },
        )
    }

    if (rejecting) {
        var reason by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { rejecting = false },
            title = { Text("Reject this order?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("The order ends here and the retailer sees your reason. The pieces go back into your stock.")
                    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("Out of stock", "Shop closed today", "Item damaged", "Too far to deliver").forEach { r ->
                            androidx.compose.material3.FilterChip(selected = reason == r, onClick = { reason = r }, label = { Text(r) })
                        }
                    }
                    OutlinedTextField(reason, { reason = it.take(300) }, label = { Text("Reason") }, placeholder = { Text("This part is sold out") })
                }
            },
            confirmButton = {
                Button(enabled = reason.isNotBlank(), onClick = {
                    rejecting = false
                    vm.reject(reason.trim(), onError = showError)
                }) { Text("Reject order") }
            },
            dismissButton = { TextButton(onClick = { rejecting = false }) { Text("Keep order") } },
        )
    }
}

private fun settleLabel(method: String) = when (method) {
    "on_delivery" -> "Settles on delivery"
    "pay_later" -> "Settles later"
    else -> "Settles directly"
}

/** How the money for this order reaches the wholesaler, and the button that says they have. */
@Composable
private fun SettleCard(o: OrderDetail, busy: Boolean, onReceived: () -> Unit) {
    val onDelivery = o.paymentMethod == "on_delivery"
    SectionCard {
        val (title, body) = when {
            o.settledAt != null -> "Received" to "You marked ${rupees(o.totalPaise)} as received on ${dateTime(o.settledAt)}."
            onDelivery && o.collectedAt != null -> "With the delivery partner" to "${o.deliveryPartner?.name ?: "The delivery partner"} has ${rupees(o.totalPaise)} for you."
            onDelivery -> "Settles on delivery" to "The delivery partner takes ${rupees(o.collectPaise ?: o.totalPaise)} from the retailer and hands it to you."
            else -> "Settles directly with you" to "Agree with the retailer how they settle ${rupees(o.totalPaise)}. The delivery partner takes nothing."
        }
        InfoRow(Icons.Outlined.Handshake, "Settlement", title, detail = body)
        val canMark = o.settledAt == null && o.status !in NEW_ORDER && (!onDelivery || o.collectedAt != null)
        if (canMark) SecondaryButton(onClick = onReceived, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("I have received ${rupees(o.totalPaise)}") }
    }
}

/** One plain sentence on what the seller should do now. */
@Composable
private fun NextStep(o: OrderDetail) {
    val text = when (o.status) {
        "placed", "forwarded" -> "Check you have every item, then accept or reject. The retailer is waiting for your answer."
        "accepted" -> "Pack the items and mark the order packed."
        "packed" -> "Packed. The order is offered to nearby delivery partners; one will come to collect it. Keep the parcel ready."
        "assigned" -> "A delivery partner is coming to pick this up. Keep the parcel ready."
        "picked_up", "out_for_delivery" -> "Picked up and on its way to the retailer."
        "delivered" -> "Delivered."
        else -> return
    }
    NoticeBanner(text, title = "What to do now", tone = if (o.status == "delivered") Tone.Success else if (o.status in UNPACKED) Tone.Warning else Tone.Info)
}

/** How far the order has come, of 5 steps the wholesaler cares about. */
private fun sellerStep(status: String) = when (status) {
    "placed", "forwarded" -> 1
    "accepted" -> 2
    "packed" -> 3
    "assigned", "picked_up", "out_for_delivery" -> 4
    "delivered" -> 5
    else -> 0
}
