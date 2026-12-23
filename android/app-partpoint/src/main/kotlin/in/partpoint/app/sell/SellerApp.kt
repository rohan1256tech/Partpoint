package `in`.partpoint.app.sell

import androidx.compose.material.icons.outlined.Schedule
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
import `in`.partpoint.core.ui.ProfileHeader
import `in`.partpoint.core.auth.push.OpenOrderFromNotification
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingViewModel
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Handshake
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Receipt
import androidx.compose.material.icons.outlined.Handshake
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Receipt
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.TextButton
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.toRoute
import `in`.partpoint.app.GeoPoint
import `in`.partpoint.app.ShopLocationField
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.MenuCard
import `in`.partpoint.core.ui.MenuRow
import `in`.partpoint.core.ui.SecondaryButton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.auth.Me
import `in`.partpoint.core.auth.PhoneNumber
import `in`.partpoint.core.auth.ui.AccountActions
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.SavingGreen
import `in`.partpoint.core.ui.dateTime
import `in`.partpoint.core.ui.rupees
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import kotlin.reflect.KClass

@Serializable data object SellerOrdersTab
@Serializable data object ProductsTab
@Serializable data object SettlementsTab
@Serializable data object SellerAccountTab
@Serializable data class SellerOrder(val id: String)
@Serializable data object SellerPayLater
@Serializable data class SellerProduct(val id: String)
/** Adds a product, or edits the one with [id]. */
@Serializable data class ProductFormRoute(val id: String? = null)
@Serializable data object StockRequests
@Serializable data object SellerReplacements

private data class SellerTabItem(val route: Any, val type: KClass<*>, val label: String, val icon: ImageVector, val selected: ImageVector)

private val SELLER_TABS = listOf(
    SellerTabItem(SellerOrdersTab, SellerOrdersTab::class, "Orders", Icons.Outlined.Receipt, Icons.Filled.Receipt),
    SellerTabItem(ProductsTab, ProductsTab::class, "Products", Icons.Outlined.Inventory2, Icons.Filled.Inventory2),
    SellerTabItem(SettlementsTab, SettlementsTab::class, "Settlements", Icons.Outlined.Handshake, Icons.Filled.Handshake),
    SellerTabItem(SellerAccountTab, SellerAccountTab::class, "Account", Icons.Outlined.Person, Icons.Filled.Person),
)

/** The wholesaler's app: orders from retailers first (the daily work), then their products, settlements and account. */
@Composable
fun SellerApp(me: Me) {
    val nav = rememberNavController()
    val entry by nav.currentBackStackEntryAsState()
    val onTab = SELLER_TABS.any { entry?.destination?.hasRoute(it.type) == true }
    OpenOrderFromNotification { nav.navigate(SellerOrder(it)) }
    Scaffold(
        bottomBar = {
            if (onTab) {
                NavigationBar {
                    SELLER_TABS.forEach { t ->
                        val selected = entry?.destination?.hasRoute(t.type) == true
                        NavigationBarItem(
                            colors = `in`.partpoint.core.ui.brandNavColors(),
                            selected = selected,
                            onClick = { nav.switchTo(t.route) },
                            icon = { Icon(if (selected) t.selected else t.icon, null) },
                            label = { Text(t.label) },
                        )
                    }
                }
            }
        },
    ) { padding ->
        NavHost(nav, startDestination = SellerOrdersTab, modifier = Modifier.padding(bottom = padding.calculateBottomPadding())) {
            composable<SellerOrdersTab> { SellerOrdersScreen(onOrder = { nav.navigate(SellerOrder(it)) }, onReplacements = { nav.navigate(SellerReplacements) }) }
            composable<SellerReplacements> { SellerReplacementsScreen(onBack = { nav.popBackStack() }, onOrder = { nav.navigate(SellerOrder(it)) }) }
            composable<ProductsTab> {
                SellerProductsScreen(onProduct = { nav.navigate(SellerProduct(it)) }, onAdd = { nav.navigate(ProductFormRoute()) }, onRequests = { nav.navigate(StockRequests) })
            }
            composable<StockRequests> { RequestsScreen(onBack = { nav.popBackStack() }, onProduct = { nav.navigate(SellerProduct(it)) }) }
            composable<ProductFormRoute> {
                ProductFormScreen(onBack = { nav.popBackStack() }, onAdded = { nav.navigate(SellerProduct(it)) { popUpTo<ProductFormRoute> { inclusive = true } } })
            }
            composable<SettlementsTab> { SettlementsScreen(onPayLater = { nav.navigate(SellerPayLater) }, onOrder = { nav.navigate(SellerOrder(it)) }) }
            composable<SellerPayLater> { `in`.partpoint.app.shop.SellerPayLaterScreen(onBack = { nav.popBackStack() }, onOrder = { nav.navigate(SellerOrder(it)) }) }
            composable<SellerAccountTab> { SellerAccountScreen(me) }
            composable<SellerOrder> { SellerOrderScreen(onBack = { nav.popBackStack() }) }
            composable<SellerProduct> { e ->
                val id = e.toRoute<SellerProduct>().id
                SellerProductScreen(onBack = { nav.popBackStack() }, onEdit = { nav.navigate(ProductFormRoute(id)) })
            }
        }
    }
}

private fun NavHostController.switchTo(route: Any) = navigate(route) {
    popUpTo(graph.findStartDestination().id) { saveState = true }
    launchSingleTop = true
    restoreState = true
}

// ------------------------------------------------------------------------------------- settlements

data class Settlements(val finance: FinanceView, val month: SalesReport, val monthLabel: String)

@HiltViewModel
class SettlementsViewModel @Inject constructor(private val api: SellerApi) : LoadingViewModel<Settlements>() {
    init {
        reload()
    }

    override suspend fun fetch(): Settlements = coroutineScope {
        val today = LocalDate.now(ZoneId.of("Asia/Kolkata"))
        val finance = async { api.finance() }
        val month = async { api.sales(today.withDayOfMonth(1).toString(), today.toString()) }
        Settlements(finance.await(), month.await(), today.month.name.lowercase().replaceFirstChar { it.uppercase() })
    }

    suspend fun received(orderId: String) {
        apiCall { api.settled(orderId) }
        reload()
    }
}

/** What still has to reach the wholesaler, order by order, and Rabzo's share. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettlementsScreen(onPayLater: () -> Unit, onOrder: (String) -> Unit, vm: SettlementsViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    `in`.partpoint.core.auth.push.RefreshOnOrderPush { vm.reload() }
    val refreshing by vm.refreshing.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    var confirming by remember { mutableStateOf<ToReceive?>(null) }
    Scaffold(topBar = { TopAppBar(title = { Text("Settlements") }) }, snackbarHost = { SnackbarHost(snackbar) }) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> PullToRefreshBox(isRefreshing = refreshing, onRefresh = { vm.reload(pullToRefresh = true) }, modifier = Modifier.padding(padding)) {
                val (finance, month, label) = s.data
                val b = finance.balance ?: Balance()
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    StatusHero(
                        eyebrow = "Still to reach you",
                        title = rupees(finance.toReceive.sumOf { it.amountPaise }),
                        subtitle = if (finance.toReceive.isEmpty()) "Everything delivered so far is settled." else "From ${finance.toReceive.size} delivered order${if (finance.toReceive.size == 1) "" else "s"}. Mark each one when you have it.",
                    )
                    if (finance.toReceive.isNotEmpty()) {
                        SectionCard(title = "To receive", icon = Icons.Outlined.Handshake) {
                            finance.toReceive.forEachIndexed { i, r ->
                                if (i > 0) CardDivider()
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Row {
                                        Text(r.retailer, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                        Text(rupees(r.amountPaise), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                                    }
                                    Text(
                                        (if (r.rider != null) "With delivery partner ${r.rider}" else "Directly from the retailer") + " · delivered ${dateTime(r.deliveredAt)}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        SecondaryButton(onClick = { confirming = r }) { Text("I have received it") }
                                        TextButton(onClick = { onOrder(r.orderId) }) { Text(r.orderNumber, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                                    }
                                }
                            }
                        }
                    }

                    MenuCard { MenuRow(Icons.Outlined.Schedule, "Settle Later orders", "What is settled, due and overdue", onPayLater) }

                    SectionCard(title = "Rabzo's share", icon = Icons.Outlined.Receipt) {
                        BillRow("Rabzo share and delivery", rupees(b.commissionOwedPaise))
                        BillRow("You have sent", rupees(b.commissionReceivedPaise), valueColor = SavingGreen)
                        CardDivider()
                        BillRow("Due to Rabzo", rupees(b.commissionDuePaise), emphasis = true)
                        finance.receipts.take(5).forEach { r -> BillRow("Received ${dateTime(r.receivedAt)}", rupees(r.amountPaise)) }
                    }

                    Text("$label so far", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Tile("Delivered orders", month.deliveredOrders.toString(), Modifier.weight(1f))
                        Tile("Your earnings", rupees(month.netPaise), Modifier.weight(1f))
                    }
                    if (month.products.isNotEmpty()) {
                        SectionCard(title = "Top sellers this month") {
                            month.products.take(5).forEachIndexed { i, p ->
                                if (i > 0) CardDivider()
                                ItemLine(name = p.name, detail = p.variant, amount = "${p.qty} sold")
                            }
                        }
                    }

                    // Only shops with orders from before direct ordering ever see this.
                    if (b.owedPaise > 0) {
                        SectionCard(title = "Earlier orders through Rabzo", icon = Icons.Outlined.Schedule) {
                            BillRow("Your goods", rupees(b.owedPaise))
                            BillRow("Sent to you", rupees(b.paidPaise), valueColor = SavingGreen)
                            CardDivider()
                            BillRow("Still to come", rupees(b.balancePaise), emphasis = true)
                        }
                    }
                }
            }
        }
    }
    confirming?.let { r ->
        AlertDialog(
            onDismissRequest = { confirming = null },
            title = { Text("Received ${rupees(r.amountPaise)}?") },
            text = { Text("Confirm only when you have it from ${r.rider ?: r.retailer}. This cannot be undone.") },
            confirmButton = {
                TextButton(onClick = {
                    confirming = null
                    scope.launch {
                        val message = try {
                            vm.received(r.orderId)
                            "Marked as received"
                        } catch (e: ApiException) {
                            e.message ?: "Could not save"
                        }
                        snackbar.showSnackbar(message)
                    }
                }) { Text("Yes, received") }
            },
            dismissButton = { TextButton(onClick = { confirming = null }) { Text("Not yet") } },
        )
    }
}

@Composable
private fun Tile(label: String, value: String, modifier: Modifier) {
    `in`.partpoint.core.ui.SectionCard(modifier) {
        Column {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        }
    }
}

// ------------------------------------------------------------------------------------- account

/** The shop's address and map point. Riders are sent to the point. */
@HiltViewModel
class ShopPlaceViewModel @Inject constructor(private val api: SellerApi) : ViewModel() {
    private val _profile = MutableStateFlow<SellerProfile?>(null)
    val profile: StateFlow<SellerProfile?> = _profile.asStateFlow()
    private val _ask = MutableStateFlow(true)
    val ask: StateFlow<Boolean> = _ask.asStateFlow()

    init {
        // Without a connection the question simply is not asked.
        viewModelScope.launch { runCatching { _profile.value = api.me().profile } }
    }

    suspend fun save(at: GeoPoint) {
        _profile.value = apiCall { api.setLocation(LocationBody(at.latitude, at.longitude)) }.profile
    }

    /** "Not now": ask again the next time the app is opened. */
    fun skip() {
        _ask.value = false
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SellerAccountScreen(me: Me, place: ShopPlaceViewModel = hiltViewModel()) {
    val shop by place.profile.collectAsStateWithLifecycle()
    Scaffold(topBar = { TopAppBar(title = { Text("Account") }) }) { padding ->
        Column(Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            ProfileHeader(me.name, "Wholesaler", listOfNotNull(me.phone?.let { "+91 ${PhoneNumber.display(it)}" }, me.email), badge = "Verified supplier")
            shop?.let { p ->
                SectionCard {
                    InfoRow(Icons.Outlined.Storefront, "Your shop", p.businessName, detail = "${p.addressLine}, ${p.city} ${p.pincode}")
                    ShopLocationField(p.location) { place.save(it) }
                }
            }
            NoticeBanner("To change your business details, contact Rabzo.", title = "Business details")
            AccountActions()
        }
    }
}
