-- Dry run for api/scripts/clear_old_webhook_delivery_bodies.py. It reads only and returns
-- counts, two times and one hash. It returns no row id, no name and no stored text.
--
-- Run it through the script, which passes the cutoff as a parameter:
--
--   uv run api/scripts/clear_old_webhook_delivery_bodies.py --cutoff 2026-01-31T10:00:00Z \
--       --details
--
-- or with psql: -X -v ON_ERROR_STOP=1 -v cutoff='2026-01-31T10:00:00Z' -f <this file>
--
-- `rows_to_clear` and `list_sha256` are the values for --expect-count and --expect-sha256.
-- The column `safe`, the conditions `authorization_mode` and `holds_text`, and the list
-- hash are the script's SAFE, AUTHORIZATION_MODE, HOLDS_TEXT and LIST_SHA256, word for
-- word. A test compares them. The script explains them.

-- Use terse output without context.
\set VERBOSITY terse
\set SHOW_CONTEXT never

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH scoped AS MATERIALIZED (
    SELECT
        d.project_id,
        d.id,
        d.created_at,
        d.data IS NOT NULL AND d.safe IS NULL AS unreadable,
        d.data IS NOT NULL AND d.safe IS NULL AND d.data::text ~* '"authorization"\s*:'
            AS unreadable_authorization,
        CASE
            WHEN json_typeof(d.safe) = 'object'
                AND json_typeof(d.safe -> 'headers') = 'object'
            THEN coalesce(
                (
                    SELECT bool_or(lower(h.name COLLATE "C") = 'authorization')
                        AND NOT bool_or(lower(h.name COLLATE "C") = 'x-agenta-signature')
                    FROM json_object_keys(d.safe -> 'headers') AS h(name)
                ),
                false
            )
            ELSE false
        END AS authorization_mode,
        (
            coalesce(json_typeof(d.safe -> 'response' -> 'body'), 'null') <> 'null'
            OR (
                coalesce(json_typeof(d.safe -> 'error'), 'null') <> 'null'
                AND (d.safe -> 'error')::text !~ '^"(Timeout: )?[A-Za-z_][A-Za-z0-9_]*"$'
            )
        ) AS holds_text,
        coalesce(json_typeof(d.safe -> 'response' -> 'body'), 'null') <> 'null' AS has_body,
        -- Not changed by the script, counted for the record: an Authorization header
        -- next to a signature header, and an authorization-mode row whose Authorization
        -- header value is not the placeholder.
        CASE
            WHEN json_typeof(d.safe -> 'headers') = 'object'
            THEN coalesce(
                (
                    SELECT bool_or(lower(h.name COLLATE "C") = 'authorization')
                        AND bool_or(lower(h.name COLLATE "C") = 'x-agenta-signature')
                    FROM json_object_keys(d.safe -> 'headers') AS h(name)
                ),
                false
            )
            ELSE false
        END AS authorization_and_signature,
        CASE
            WHEN json_typeof(d.safe -> 'headers') = 'object'
            THEN coalesce(
                (
                    SELECT bool_or(
                            lower(h.key COLLATE "C") = 'authorization'
                            AND h.value::text <> '"[REDACTED]"'
                        )
                        AND NOT bool_or(lower(h.key COLLATE "C") = 'x-agenta-signature')
                    FROM json_each(d.safe -> 'headers') AS h
                ),
                false
            )
            ELSE false
        END AS other_authorization_value
    FROM (
        SELECT
            t.*,
            CASE WHEN pg_input_is_valid(regexp_replace(t.data::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1\\uE000', 'g'), 'jsonb')
                THEN (regexp_replace(t.data::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1\\uE000', 'g'))::json
            END AS safe
        FROM webhook_deliveries t
    ) AS d
    WHERE d.created_at < :'cutoff'::timestamptz
),
s AS (
    SELECT scoped.*, authorization_mode AND holds_text AS to_clear, p.organization_id
    FROM scoped
    LEFT JOIN projects p ON p.id = scoped.project_id
)
SELECT 1 AS section, 'deliveries_before_cutoff' AS measure, count(*)::text AS value
FROM s
UNION ALL
SELECT 1, 'deliveries_in_authorization_mode', count(*)::text
FROM s WHERE authorization_mode
UNION ALL
SELECT 1, 'deliveries_not_in_authorization_mode_untouched', count(*)::text
FROM s WHERE NOT authorization_mode
UNION ALL
SELECT 2, 'rows_to_clear', count(*)::text FROM s WHERE to_clear
UNION ALL
SELECT 2, 'rows_to_clear_with_response_body', count(*)::text
FROM s WHERE to_clear AND has_body
UNION ALL
SELECT 2, 'rows_to_clear_with_error_text_only', count(*)::text
FROM s WHERE to_clear AND NOT has_body
UNION ALL
SELECT 2, 'oldest_created_at_utc',
    to_char(min(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
FROM s WHERE to_clear
UNION ALL
SELECT 2, 'newest_created_at_utc',
    to_char(max(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
FROM s WHERE to_clear
UNION ALL
SELECT 2, 'distinct_projects', count(DISTINCT project_id)::text FROM s WHERE to_clear
UNION ALL
SELECT 2, 'distinct_organizations', count(DISTINCT organization_id)::text
FROM s WHERE to_clear
UNION ALL
SELECT 2, 'list_sha256',
    encode(sha256(convert_to(coalesce(string_agg(
        s.project_id::text || ':' || s.id::text, E'\n'
        ORDER BY (s.project_id::text || ':' || s.id::text) COLLATE "C"
    ) FILTER (WHERE s.to_clear), ''), 'UTF8')), 'hex')
FROM s
UNION ALL
SELECT 3, 'month_' || to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM'), count(*)::text
FROM s WHERE to_clear
GROUP BY 2
UNION ALL
SELECT 4, 'unreadable_rows_not_cleared', count(*)::text FROM s WHERE unreadable
UNION ALL
SELECT 4, 'unreadable_rows_that_name_an_authorization_header', count(*)::text
FROM s WHERE unreadable_authorization
UNION ALL
SELECT 4, 'rows_with_authorization_and_signature_headers_untouched', count(*)::text
FROM s WHERE authorization_and_signature
UNION ALL
SELECT 4, 'authorization_mode_rows_with_a_header_value_other_than_the_placeholder_untouched',
    count(*)::text
FROM s WHERE other_authorization_value
ORDER BY 1, 2;

ROLLBACK;
