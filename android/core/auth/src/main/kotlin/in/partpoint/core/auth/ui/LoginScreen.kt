package `in`.partpoint.core.auth.ui

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import `in`.partpoint.core.auth.AuthRepository
import `in`.partpoint.core.auth.OtpOutcome
import `in`.partpoint.core.auth.PhoneNumber
import `in`.partpoint.core.network.ApiException
import `in`.partpoint.core.ui.ErrorText
import `in`.partpoint.core.ui.PrimaryButton
import `in`.partpoint.core.ui.ScreenColumn
import `in`.partpoint.core.ui.SecureScreen
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class LoginState(
    val login: String = "",
    val password: String = "",
    val busy: Boolean = false,
    val error: String? = null,
)

@HiltViewModel
class LoginViewModel @Inject constructor(private val auth: AuthRepository) : ViewModel() {
    private val _state = MutableStateFlow(LoginState())
    val state: StateFlow<LoginState> = _state.asStateFlow()

    fun onLogin(v: String) = _state.update { it.copy(login = v.take(60), error = null) }
    fun onPassword(v: String) = _state.update { it.copy(password = v, error = null) }

    fun signIn() {
        val s = _state.value
        if (s.busy) return
        if (s.login.isBlank() || s.password.isEmpty()) {
            _state.update { it.copy(error = "Enter your user ID or mobile number, and your password") }
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                auth.signInWithPassword(s.login, s.password) // the session flow moves the app on
                _state.update { it.copy(password = "") }
            } catch (e: ApiException) {
                _state.update { it.copy(error = e.message) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }
}

/** Sign in with a user ID or mobile number and a password, shared by both apps. */
@Composable
fun LoginScreen(
    appTitle: String,
    tagline: String,
    onCreateAccount: () -> Unit,
    vm: LoginViewModel = hiltViewModel(),
) {
    val s by vm.state.collectAsStateWithLifecycle()
    ScreenColumn {
        `in`.partpoint.core.ui.BrandHero(photo = `in`.partpoint.core.ui.BrandPhotos.Repair) {
            Spacer(Modifier.height(40.dp))
            `in`.partpoint.core.ui.BrandMark(size = 56.dp)
            Spacer(Modifier.height(14.dp))
            `in`.partpoint.core.ui.Wordmark(textSize = 32.sp, onDark = true, showMark = false, suffix = appTitle.removePrefix(`in`.partpoint.core.ui.Brand.NAME).trim().ifEmpty { null })
            Text(`in`.partpoint.core.ui.Brand.TAGLINE, style = MaterialTheme.typography.titleSmall, color = `in`.partpoint.core.ui.BrandColors.Orange)
            Spacer(Modifier.height(8.dp))
            Text(tagline, style = MaterialTheme.typography.bodyMedium, color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.8f))
        }
        Text("Sign in", style = MaterialTheme.typography.titleLarge)
        OutlinedTextField(
            value = s.login,
            onValueChange = vm::onLogin,
            label = { Text("User ID or mobile number") }, placeholder = { Text("sharma.mobiles or 98765 43210") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next),
            modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.Username },
        )
        PasswordField("Password", s.password, vm::onPassword)
        ErrorText(s.error)
        PrimaryButton("Sign in", onClick = vm::signIn, loading = s.busy)
        Text(
            "Our team approves every sign-in, and your account works on one phone at a time. Forgot your password? Contact Rabzo.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        TextButton(onClick = onCreateAccount) { Text("New here? Create an account") }
    }
}

private val USERNAME = Regex("[a-z][a-z0-9._]{3,29}")

fun credentialsValid(phone: String, username: String, password: String) =
    PhoneNumber.normalize(phone) != null && USERNAME.matches(username) && password.length >= 8

/** The sign-in details on both sign-up forms. */
@Composable
fun CredentialFields(
    phone: String,
    onPhone: (String) -> Unit,
    username: String,
    onUsername: (String) -> Unit,
    password: String,
    onPassword: (String) -> Unit,
) {
    val usernameOk = username.isEmpty() || USERNAME.matches(username)
    OutlinedTextField(
        value = phone,
        onValueChange = { v -> onPhone(v.filter { it.isDigit() || it == '+' || it == ' ' }.take(16)) },
        label = { Text("Mobile number") }, placeholder = { Text("98765 43210") },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedTextField(
        value = username,
        onValueChange = { onUsername(it.trim().lowercase().take(30)) },
        label = { Text("Choose a user ID") }, placeholder = { Text("sharma.mobiles") },
        singleLine = true,
        isError = !usernameOk,
        supportingText = { Text("4 to 30 letters, numbers, dots or underscores, starting with a letter") },
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next),
        modifier = Modifier.fillMaxWidth(),
    )
    PasswordField("Choose a password (8 or more characters)", password, onPassword, newPassword = true)
}
