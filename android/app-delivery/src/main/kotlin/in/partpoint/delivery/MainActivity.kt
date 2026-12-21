package `in`.partpoint.delivery

import `in`.partpoint.core.auth.push.PushRegistrar
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.FilterChip
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.auth.AuthRepository
import `in`.partpoint.core.auth.Me
import `in`.partpoint.core.auth.PhoneNumber
import `in`.partpoint.core.auth.Session
import `in`.partpoint.core.auth.SignupProfile
import `in`.partpoint.core.auth.ui.AccountActions
import `in`.partpoint.core.auth.ui.ConsentText
import `in`.partpoint.core.auth.ui.CredentialFields
import `in`.partpoint.core.auth.ui.credentialsValid
import `in`.partpoint.core.auth.ui.LoginScreen
import `in`.partpoint.core.auth.ui.PendingApprovalScreen
import `in`.partpoint.core.auth.ui.SessionViewModel
import `in`.partpoint.core.auth.ui.SignedOutNotice
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.ui.ErrorText
import `in`.partpoint.core.ui.FormSection
import `in`.partpoint.core.ui.SignupHeader
import `in`.partpoint.core.ui.LoadingScreen
import `in`.partpoint.core.ui.PartpointTheme
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.ScreenColumn
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    @Inject lateinit var push: PushRegistrar

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Opened from a notification: remember which order to show.
        handle(intent)
        enableEdgeToEdge()
        setContent { PartpointTheme { Root() } }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: android.content.Intent?) {
        // A job offer opened from the lock screen: show over it and wake the screen, like a call.
        if (intent?.getStringExtra(`in`.partpoint.core.auth.push.EXTRA_TYPE) == "job") {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        push.handleLaunch(intent)
    }
}

@Serializable private data object Login
@Serializable private data object Signup

@Composable
private fun Root(vm: SessionViewModel = hiltViewModel()) {
    val session by vm.session.collectAsStateWithLifecycle()
    when (val s = session) {
        Session.Loading -> `in`.partpoint.core.ui.BrandSplash(`in`.partpoint.core.ui.Brand.TAGLINE)
        is Session.SignedOut -> SignedOutFlow(s.notice)
        is Session.Active -> if (s.me.isApproved) RiderApp(s.me) else PendingApprovalScreen(s.me)
    }
}

@Composable
private fun SignedOutFlow(notice: String?) {
    val nav = rememberNavController()
    NavHost(nav, startDestination = Login) {
        composable<Login> {
            Column {
                SignedOutNotice(notice)
                LoginScreen(
                    appTitle = `in`.partpoint.core.ui.Brand.DELIVERY_APP,
                    tagline = "Pick up mobile parts from wholesalers and deliver them to shops near you.",
                    onCreateAccount = { nav.navigate(Signup) { launchSingleTop = true } },
                )
            }
        }
        composable<Signup> { RiderSignupScreen(onBack = { nav.popBackStack() }) }
    }
}

private val VEHICLES = listOf("Bike", "Scooter", "Electric scooter", "Auto", "Van")

// The same check as the server: state plates (MH12AB1234) and Bharat series (22BH1234AA).
private val VEHICLE_NUMBER = Regex("([A-Z]{2}\\d{1,2}[A-Z]{0,3}\\d{4}|\\d{2}BH\\d{4}[A-Z]{1,2})")

fun cleanVehicleNumber(typed: String) = typed.uppercase().replace(Regex("[\\s-]"), "")
fun isVehicleNumber(typed: String) = VEHICLE_NUMBER.matches(cleanVehicleNumber(typed))

@HiltViewModel
class RiderSignupViewModel @Inject constructor(val auth: AuthRepository) : ViewModel()

@Composable
private fun RiderSignupScreen(onBack: () -> Unit, vm: RiderSignupViewModel = hiltViewModel()) {
    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var vehicleType by remember { mutableStateOf("") }
    var vehicleNumber by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    ScreenColumn {
        SignupHeader(
            title = "Join as a delivery partner",
            subtitle = "Pick up packed orders from wholesalers and deliver them to shops near you.",
        )
        FormSection("Sign-in details")
        CredentialFields(phone, { phone = it }, username, { username = it }, password, { password = it })
        FormSection("About you")
        OutlinedTextField(name, { name = it }, label = { Text("Your name") }, placeholder = { Text("Raju Patil") }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words), modifier = Modifier.fillMaxWidth())
        FormSection("Your vehicle")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VEHICLES.forEach { v -> FilterChip(selected = vehicleType == v, onClick = { vehicleType = v }, label = { Text(v) }) }
        }
        val numberWrong = vehicleNumber.isNotEmpty() && !isVehicleNumber(vehicleNumber)
        OutlinedTextField(vehicleNumber, { vehicleNumber = it.uppercase().take(15) }, label = { Text("Vehicle number") }, placeholder = { Text("MH12AB1234") }, singleLine = true,
            isError = numberWrong,
            supportingText = { Text(if (numberWrong) "Enter it as on the number plate, like MH12AB1234" else "Compulsory, as on the number plate") },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters), modifier = Modifier.fillMaxWidth())
        Text(
            "Your phone number is shared with the shop and the wholesaler of each order you deliver, so they can reach you.",
            style = MaterialTheme.typography.bodySmall,
        )
        ConsentText(prefix = "By joining you agree to the Rabzo ")
        ErrorText(error)
        PrimaryButton("Join", enabled = name.isNotBlank() && vehicleType.isNotEmpty() && isVehicleNumber(vehicleNumber) && credentialsValid(phone, username, password), loading = busy, onClick = {
            scope.launch {
                busy = true
                error = null
                try {
                    vm.auth.registerWithPassword(
                        requireNotNull(PhoneNumber.normalize(phone)), // checked by credentialsValid
                        username,
                        password,
                        name.trim(),
                        SignupProfile.Delivery(vehicleType, cleanVehicleNumber(vehicleNumber)),
                    )
                } catch (e: ApiException) {
                    error = e.message
                } finally {
                    busy = false
                }
            }
        })
        TextButton(onClick = onBack) { Text("Back") }
    }
}
