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
        Session.Loading -> `in`.partpoint.core.ui.BrandSplash("Deliver orders. Earn on every drop.")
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
                    appTitle = "Sakshay Connect Delivery",
                    tagline = "Deliver mobile parts and accessories to shops near you, and earn on every drop.",
                    onCreateAccount = { nav.navigate(Signup) { launchSingleTop = true } },
                )
            }
        }
        composable<Signup> { RiderSignupScreen(onBack = { nav.popBackStack() }) }
    }
}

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
        OutlinedTextField(name, { name = it }, label = { Text("Your name") }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words), modifier = Modifier.fillMaxWidth())
        FormSection("Your vehicle")
        OutlinedTextField(vehicleType, { vehicleType = it.take(30) }, label = { Text("Vehicle (e.g. bike, scooter)") }, singleLine = true,
            modifier = Modifier.fillMaxWidth())
        OutlinedTextField(vehicleNumber, { vehicleNumber = it.uppercase().take(15) }, label = { Text("Vehicle number (optional)") }, singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters), modifier = Modifier.fillMaxWidth())
        Text(
            "Your phone number is shared with the shop and the wholesaler of each order you deliver, so they can reach you.",
            style = MaterialTheme.typography.bodySmall,
        )
        ConsentText(prefix = "By joining you agree to the Sakshay Connect ")
        ErrorText(error)
        PrimaryButton("Join", enabled = name.isNotBlank() && credentialsValid(phone, username, password), loading = busy, onClick = {
            scope.launch {
                busy = true
                error = null
                try {
                    vm.auth.registerWithPassword(
                        requireNotNull(PhoneNumber.normalize(phone)), // checked by credentialsValid
                        username,
                        password,
                        name.trim(),
                        SignupProfile.Delivery(vehicleType.trim().ifEmpty { null }, vehicleNumber.trim().ifEmpty { null }),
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
