from sqlalchemy import (
    String,
    func,
    type_coerce,
    TypeDecorator,
)
from sqlalchemy.dialects.postgresql import BYTEA

from oss.src.core.secrets.context import get_crypt_key


class PGPString(TypeDecorator):
    """
    SQLAlchemy TypeDecorator for dynamic PGP encryption/decryption
    Uses a context variable to manage the crypt key (`AGENTA_CRYPT_KEY`). Only older
    migrations use it; the DAO reads and writes the column itself.
    """

    impl = BYTEA
    cache_ok = True

    def bind_expression(self, bindvalue):
        """
        Encrypt the value using the crypt key context ==

        Args:
            bindvalue (Any): The value to encrypt

        Returns:
            Encrypted value

        Exceptions:
            ValueError: If no crypt key is set in context
        """

        bindvalue = type_coerce(bindvalue, String)
        crypt_key = get_crypt_key()
        if crypt_key is None:
            raise ValueError(
                "Crypt key must be set in the context before using PGPString."
            )

        return func.pgp_sym_encrypt(bindvalue, crypt_key)

    def column_expression(self, col):
        """
        Decrypt the value using the current context passphrase

        Args:
            col (Any): The encrypted column

        Returns:
            Decrypted value

        Exceptions:
            ValueError: If no crypt key is set in context
        """

        crypt_key = get_crypt_key()
        if crypt_key is None:
            raise ValueError(
                "Crypt key must be set in the context before using PGPString."
            )
        return func.pgp_sym_decrypt(col, crypt_key)
