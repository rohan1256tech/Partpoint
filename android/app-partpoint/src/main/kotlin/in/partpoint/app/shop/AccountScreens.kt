package `in`.partpoint.app.shop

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
import `in`.partpoint.core.ui.SecondaryButton
import `in`.partpoint.core.ui.ProfileHeader
import `in`.partpoint.core.ui.MenuRow
import `in`.partpoint.core.ui.MenuCard
import androidx.compose.material.icons.outlined.Receipt
import `in`.partpoint.core.ui.Load
import `in`.partpoint.core.ui.LoadingViewModel
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.auth.Me
import `in`.partpoint.core.auth.PhoneNumber
import `in`.partpoint.core.auth.ui.AccountActions
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.network.apiCall
import `in`.partpoint.core.ui.ErrorState
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.MessageState
import kotlinx.coroutines.launch
import javax.inject.Inject

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountScreen(me: Me, onOrders: () -> Unit, onPayLater: () -> Unit, onAddresses: () -> Unit, onWishlist: () -> Unit) {
    Scaffold(topBar = { TopAppBar(title = { Text("Account") }) }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            ProfileHeader(me.name, "Retailer", listOfNotNull(me.phone?.let { "+91 ${PhoneNumber.display(it)}" }, me.email), badge = "Verified business")
            MenuCard {
                MenuRow(Icons.Outlined.Receipt, "My orders", "Track orders and download GST invoices", onOrders)
                MenuRow(Icons.Outlined.Schedule, "Settle Later", "Your paired shops, limits and due dates", onPayLater)
                MenuRow(Icons.Outlined.LocationOn, "Saved addresses", "Where we deliver your parts", onAddresses)
                MenuRow(Icons.Outlined.FavoriteBorder, "Wishlist", "Parts you saved for later", onWishlist)
            }
            AccountActions()
        }
    }
}

private fun Modifier.clickableRow(onClick: () -> Unit) =
    this.then(Modifier.clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onClick))

// ------------------------------------------------------------------------------------- addresses

@HiltViewModel
class AddressesViewModel @Inject constructor(private val api: ShopApi) : LoadingViewModel<List<Address>>() {
    init {
        reload()
    }

    override suspend fun fetch() = api.addresses().items
    suspend fun save(id: String?, input: AddressInput) {
        apiCall { if (id == null) api.addAddress(input) else api.updateAddress(id, input) }
        reload()
    }

    suspend fun delete(id: String) {
        apiCall { api.deleteAddress(id) }
        reload() // the server may promote another address to default
    }

    suspend fun makeDefault(a: Address) = save(a.id, a.toInput().copy(isDefault = true))
}

fun Address.toInput() = AddressInput(label, contactName, contactPhone, line1, line2, landmark, city, state, pincode, latitude, longitude, isDefault)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddressesScreen(onBack: () -> Unit, vm: AddressesViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    var editing by rememberSaveable { mutableStateOf<String?>(null) } // address id, "new", or null
    var confirmDelete by remember { mutableStateOf<Address?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    fun act(block: suspend () -> Unit) = scope.launch {
        try {
            block()
        } catch (e: ApiException) {
            snackbar.showSnackbar(e.message ?: "Something went wrong")
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Saved addresses") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> LazyColumn(Modifier.padding(padding), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (s.data.isEmpty() && editing == null) {
                    item { Box(Modifier.fillMaxWidth()) { MessageState(Icons.Outlined.LocationOn, "No saved addresses", "Add your shop address so checkout is one tap.") } }
                }
                items(s.data, key = { it.id }) { a ->
                    if (editing == a.id) {
                        AddressForm(a, onSave = { vm.save(a.id, it); editing = null }, onCancel = { editing = null })
                    } else {
                        SectionCard(highlight = a.isDefault) {
                            InfoRow(
                                androidx.compose.material.icons.Icons.Outlined.Storefront,
                                if (a.isDefault) "${a.label} · Default" else a.label,
                                "${a.contactName} · ${a.contactPhone}",
                                detail = a.oneLine(),
                            )
                            if (!a.hasLocation) `in`.partpoint.app.ShopLocationField(null) { at -> vm.save(a.id, a.toInput().copy(latitude = at.latitude, longitude = at.longitude)) }
                            Row {
                                TextButton(onClick = { editing = a.id }) { Text("Edit") }
                                if (!a.isDefault) TextButton(onClick = { act { vm.makeDefault(a) } }) { Text("Make default") }
                                Spacer(Modifier.weight(1f))
                                TextButton(onClick = { confirmDelete = a }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
                            }
                        }
                    }
                }
                item {
                    if (editing == "new") {
                        AddressForm(onSave = { vm.save(null, it); editing = null }, onCancel = { editing = null })
                    } else {
                        SecondaryButton(onClick = { editing = "new" }) { Text("Add a new address") }
                    }
                }
            }
        }
    }
    confirmDelete?.let { a ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { confirmDelete = null },
            title = { Text("Delete this address?") },
            text = { Text("${a.label}: ${a.oneLine()}") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = null
                    act { vm.delete(a.id) }
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text("Keep") } },
        )
    }
}

// ------------------------------------------------------------------------------------- wishlist

@HiltViewModel
class WishlistViewModel @Inject constructor(private val api: ShopApi) : LoadingViewModel<List<ProductSummary>>() {
    init {
        reload()
    }

    override suspend fun fetch() = api.wishlist().items
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WishlistScreen(onBack: () -> Unit, onProduct: (String) -> Unit, vm: WishlistViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { vm.reload() }
    `in`.partpoint.core.auth.push.RefreshOnOrderPush(intervalMs = 60_000) { vm.reload() }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Wishlist") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Back") } },
            )
        },
    ) { padding ->
        when (val s = state) {
            Load.Loading -> LoadingScreen()
            is Load.Failed -> ErrorState(s.message) { vm.reload() }
            is Load.Ready -> if (s.data.isEmpty()) {
                Box(Modifier.padding(padding)) { MessageState(Icons.Outlined.FavoriteBorder, "Nothing saved yet", "Tap the heart on a product to keep it here for later.") }
            } else {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(148.dp),
                    contentPadding = PaddingValues(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.padding(padding),
                ) {
                    items(s.data, key = { it.id }) { p -> ProductCard(p) { onProduct(p.id) } }
                }
            }
        }
    }
}
