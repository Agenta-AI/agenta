"""Conditions on the kind of a secret that also work before the migration of that kind.

They compare the kind as text. Postgres refuses a whole query that names an enum label it
does not have, and an API that is newer than its database must still read the other secrets.
"""

from sqlalchemy import Text, cast, or_

from oss.src.core.secrets.enums import PLATFORM_SECRET_KINDS
from oss.src.dbs.postgres.secrets.dbes import SecretsDBE

# Postgres enum labels are the member NAMES.
KIND_LABEL = cast(SecretsDBE.kind, Text)

NOT_PLATFORM_KIND = or_(
    SecretsDBE.kind.is_(None),
    KIND_LABEL.not_in([kind.name for kind in sorted(PLATFORM_SECRET_KINDS)]),
)
