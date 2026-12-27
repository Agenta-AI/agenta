"""Protect the project MCP tool namespace across both connection tables."""

from alembic import op

revision = "oss000000075"
down_revision = "oss000000074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Match tool_prefix(), including the whitespace stripped by Python str.strip().
    op.execute(
        r"""
        CREATE FUNCTION mcp_tool_prefix(value text) RETURNS text
        LANGUAGE sql IMMUTABLE STRICT AS $$
            SELECT regexp_replace(
                btrim(value, U&'\0009\000a\000b\000c\000d\001c\001d\001e\001f\0020\0085\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000')
                COLLATE "C", '[^A-Za-z0-9_]', '_', 'g'
            )
        $$
        """
    )
    op.execute(
        """
        CREATE FUNCTION mcp_prefix_taken(target_project uuid, prefix text,
                                         source_table text DEFAULT '', source_id uuid DEFAULT NULL)
        RETURNS boolean LANGUAGE sql STABLE AS $$
            SELECT prefix <> '' AND EXISTS (
                SELECT FROM mcps_endpoints
                WHERE project_id = target_project AND mcp_tool_prefix(name) = prefix
                  AND (source_table <> 'mcps_endpoints' OR id <> source_id)
                UNION ALL
                SELECT FROM gateway_connections
                WHERE project_id = target_project AND provider_key = 'composio'
                  AND mcp_tool_prefix(name) = prefix
                  AND (source_table <> 'gateway_connections' OR id <> source_id)
            )
        $$
        """
    )
    # Only check new claims. Existing duplicates can still be edited or renamed away.
    op.execute(
        """
        CREATE FUNCTION check_mcp_tool_prefix() RETURNS trigger
        LANGUAGE plpgsql AS $$
        DECLARE
            prefix text := mcp_tool_prefix(NEW.name);
        BEGIN
            IF NEW.project_id IS NULL OR prefix IS NULL OR prefix = '' THEN
                RETURN NEW;
            END IF;
            IF TG_OP = 'UPDATE' AND NEW.project_id = OLD.project_id
                AND prefix = mcp_tool_prefix(OLD.name)
                AND (TG_TABLE_NAME = 'mcps_endpoints' OR to_jsonb(OLD)->>'provider_key' = 'composio')
            THEN
                RETURN NEW;
            END IF;

            -- Separate statements so the read gets a fresh READ COMMITTED snapshot
            -- after a concurrent writer releases the lock.
            PERFORM pg_advisory_xact_lock(hashtextextended(NEW.project_id::text || prefix, 0));
            IF mcp_prefix_taken(NEW.project_id, prefix, TG_TABLE_NAME, NEW.id) THEN
                RAISE unique_violation USING MESSAGE = 'uq_project_mcp_tool_prefix',
                    CONSTRAINT = 'uq_project_mcp_tool_prefix';
            END IF;
            RETURN NEW;
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER enforce_mcp_tool_prefix
        AFTER INSERT OR UPDATE OF name, project_id ON mcps_endpoints
        FOR EACH ROW EXECUTE FUNCTION check_mcp_tool_prefix()
        """
    )
    op.execute(
        """
        CREATE TRIGGER enforce_mcp_tool_prefix
        AFTER INSERT OR UPDATE OF name, project_id, provider_key ON gateway_connections
        FOR EACH ROW WHEN (NEW.provider_key = 'composio')
        EXECUTE FUNCTION check_mcp_tool_prefix()
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DROP TRIGGER enforce_mcp_tool_prefix ON gateway_connections")
    op.execute("DROP TRIGGER enforce_mcp_tool_prefix ON mcps_endpoints")
    op.execute("DROP FUNCTION check_mcp_tool_prefix()")
    op.execute("DROP FUNCTION mcp_prefix_taken(uuid, text, text, uuid)")
    op.execute("DROP FUNCTION mcp_tool_prefix(text)")
