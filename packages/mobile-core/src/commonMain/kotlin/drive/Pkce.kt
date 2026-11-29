package cool.linker.edit.core.drive

import kotlin.io.encoding.Base64

internal expect fun sha256(bytes: ByteArray): ByteArray

/** Bytes from the system's cryptographically secure random number generator. */
internal expect fun secureRandomBytes(size: Int): ByteArray

internal fun base64url(bytes: ByteArray): String = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT).encode(bytes)

/** Proof Key for Code Exchange (RFC 7636), S256: the verifier stays on the device, the challenge goes to Google. */
internal class Pkce(val verifier: String = base64url(secureRandomBytes(32))) {
    val challenge = base64url(sha256(verifier.encodeToByteArray()))
}
