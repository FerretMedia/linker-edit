package cool.linker.edit.core

import io.ktor.util.sha256
import kotlin.io.encoding.Base64

/** Proof Key for Code Exchange (RFC 7636), S256. */
class PKCE(val verifier: String = randomString(32)) {
    val challenge: String = base64url(sha256(verifier.encodeToByteArray()))

    companion object {
        fun base64url(bytes: ByteArray): String = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT).encode(bytes)

        fun randomString(bytes: Int): String = base64url(secureRandomBytes(bytes))
    }
}

/** From the system's cryptographically secure generator. */
internal expect fun secureRandomBytes(count: Int): ByteArray
