"""Conditions on the kind of a secret, for every query that must work before a migration.

They compare the kind as text. Postgres refuses a whole query that names an enum label it
does not have, so an API that is newer than its database could read no secret at all.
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
