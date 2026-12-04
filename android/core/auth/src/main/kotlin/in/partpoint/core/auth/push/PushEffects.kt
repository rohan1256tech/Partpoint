package `in`.partpoint.core.auth.push

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class PushViewModel @Inject constructor(val registrar: PushRegistrar) : ViewModel()

/** Opens the order from a tapped notification once the signed-in app is showing. */
@Composable
fun OpenOrderFromNotification(vm: PushViewModel = hiltViewModel(), open: (orderId: String) -> Unit) {
    val pending by vm.registrar.openOrder.collectAsStateWithLifecycle()
    val onOpen by rememberUpdatedState(open)
    LaunchedEffect(pending) {
        pending?.let {
            vm.registrar.consumeOpenOrder()
            onOpen(it)
        }
    }
}

/** How often a visible screen fetches fresh data on its own. */
const val LIVE_REFRESH_MS = 15_000L

/**
 * Keeps a screen up to date without pulling down: [refresh] runs when a push about an order
 * arrives, when the screen comes back into view, and every [intervalMs] while it is showing.
 * Nothing runs while the app is in the background. Pass a quiet reload (no spinner).
 */
@Composable
fun RefreshOnOrderPush(vm: PushViewModel = hiltViewModel(), intervalMs: Long = LIVE_REFRESH_MS, refresh: () -> Unit) {
    val onRefresh by rememberUpdatedState(refresh)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle, intervalMs) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            launch { vm.registrar.orderPushes.collect { onRefresh() } }
            var first = true
            while (true) {
                // The screen loads itself when it first opens; refresh on later returns.
                if (!first) onRefresh()
                first = false
                delay(intervalMs)
            }
        }
    }
}
