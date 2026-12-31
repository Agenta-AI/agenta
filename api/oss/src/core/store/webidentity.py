"""Web-identity tokens for the SeaweedFS store STS path.

ONLY FOR SEAWEEDFS (the bundled dev store). SeaweedFS's OIDC IAM vends short-lived
scoped credentials only via `AssumeRoleWithWebIdentity`, which validates an RS256 JWT
against a JWKS the provider fetches — there is no HMAC/`GetFederationToken` path. So the
API acts as its own OIDC issuer: it holds an RSA private key (same trust boundary as the
store master key — never reaches the runner), mints a short-lived RS256 web-identity token
per request, and serves the public half at `/.well-known/jwks.json` for SeaweedFS to verify.

Real S3/R2/MinIO have native STS and never hit this — `storage.sign_temp_credentials` builds
the same inline session policy regardless; only this token-vending half is SeaweedFS-shaped.

The token's `sub`/`aud` pin it to the store role declared in the IAM config; the inline
session policy enforces the prefix scope. Expiry mirrors the auth secret token (15 min).
"""

from base64 import urlsafe_b64encode
from datetime import datetime, timezone, timedelta
from functools import lru_cache

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt import encode

from oss.src.utils.env import env

# The store role the IAM config trusts; the web-identity token assumes it.
STORE_AUDIENCE = "agenta-store"
STORE_SUBJECT = "agenta-store"

# Key id published in the JWKS and stamped in the token header so the store can
# select the matching key (a versioned kid can be introduced later for rotation).
_KID = "agenta-store"

_TOKEN_TTL_SECONDS = 15 * 60


def _b64u_uint(value: int) -> str:
    length = (value.bit_length() + 7) // 8
    return urlsafe_b64encode(value.to_bytes(length, "big")).rstrip(b"=").decode()


@lru_cache(maxsize=1)
def _private_key() -> rsa.RSAPrivateKey:
    """The RSA key signing web-identity tokens: `AGENTA_STORE_JWT_PRIVATE_KEY` (PEM), the same
    on every API replica, because the store caches one JWKS and checks tokens from each one."""
    pem = (env.store.jwt_private_key or "").strip()
    if not pem:
        raise RuntimeError(
            "AGENTA_STORE_JWT_PRIVATE_KEY is required for the bundled store."
        )
    return serialization.load_pem_private_key(pem.encode(), password=None)


def jwt_key_missing() -> bool:
    """True when no web-identity key is set. The API refuses to start the bundled store then."""
    return not (env.store.jwt_private_key or "").strip()


def role_arn() -> str:
    """ARN of the store role the IAM config declares; assumed via the web-identity token."""
    return f"arn:aws:iam::role/{STORE_SUBJECT}"


def issuer() -> str:
    """The `iss` claim and OIDC issuer the store IAM config is configured with.

    Must be the in-network URL the store uses to reach this API's JWKS.
    """
    return env.store.jwt_issuer


def mint_web_identity_token(*, ttl_seconds: int = _TOKEN_TTL_SECONDS) -> str:
    """A short-lived RS256 JWT the store accepts for AssumeRoleWithWebIdentity."""
    now = datetime.now(timezone.utc)
    claims = {
        "iss": issuer(),
        "sub": STORE_SUBJECT,
        "aud": STORE_AUDIENCE,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=ttl_seconds)).timestamp()),
    }
    return encode(
        payload=claims,
        key=_private_key(),
        algorithm="RS256",
        headers={"kid": _KID},
    )


def jwks() -> dict:
    """Public JWKS for `/.well-known/jwks.json` — the store fetches this to verify."""
    numbers = _private_key().public_key().public_numbers()
    return {
        "keys": [
            {
                "kty": "RSA",
                "use": "sig",
                "alg": "RS256",
                "kid": _KID,
                "n": _b64u_uint(numbers.n),
                "e": _b64u_uint(numbers.e),
            }
        ]
    }
