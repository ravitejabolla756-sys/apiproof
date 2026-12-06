-- MY OWL V1 PostgreSQL tenant-security migration candidate.
--
-- This file is intentionally NOT registered in the application migrator. IDs
-- 024-027 have unresolved historical collisions, and this artifact must not be
-- applied to an existing database until ledger/schema evidence and a trusted
-- application-role identity bridge are approved.
--
-- Preconditions for an approved disposable database:
--   1. The schema has been migrated through the reviewed baseline.
--   2. The application role cannot SET ROLE to the migration role.
--   3. The application role is not a table owner and has no BYPASSRLS.
--   4. The application sets app.session_id/app.user_id/app.workspace_id only
--      after server-side session authentication, in the same transaction.
--   5. The owner has reviewed the role names and grants in this file.

BEGIN;

-- PG-01: repository identity is part of every parent reference.
-- This candidate requires the reviewed baseline and validates existing rows.
-- It is not authorized for an existing database.
DO $pg01$
DECLARE
  spec record;
  rel regclass;
  parent_rel regclass;
  keys smallint[];
  parent_keys smallint[];
  named_exists boolean;
  named_matches boolean;
  matching_exists boolean;
BEGIN
  -- Verify the baseline's required columns and nullability. Missing tables or
  -- columns must fail, not silently skip a tenant-owned relationship.
  FOR spec IN SELECT * FROM (VALUES
    ('repositories', 'id'), ('repositories', 'workspace_id'),
    ('scans', 'id'), ('scans', 'repository_id'),
    ('findings', 'id'), ('findings', 'scan_id'), ('findings', 'repository_id'),
    ('migrations', 'id'), ('migrations', 'finding_id'), ('migrations', 'repository_id'),
    ('pull_requests', 'id'), ('pull_requests', 'migration_id'), ('pull_requests', 'repository_id')
  ) AS required(table_name, column_name) LOOP
    rel := to_regclass(format('public.%I', spec.table_name));
    IF rel IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = rel AND a.attname = spec.column_name
        AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
    ) THEN
      RAISE EXCEPTION 'PG01_REQUIRED_COLUMN_INVALID: %.%', spec.table_name, spec.column_name;
    END IF;
  END LOOP;

  -- The authoritative baseline already has these single-column foreign keys
  -- with ON DELETE CASCADE. Verify them rather than add duplicate constraints.
  FOR spec IN SELECT * FROM (VALUES
    ('scans', 'repository_id', 'repositories'),
    ('findings', 'repository_id', 'repositories'),
    ('findings', 'scan_id', 'scans'),
    ('migrations', 'repository_id', 'repositories'),
    ('migrations', 'finding_id', 'findings'),
    ('pull_requests', 'repository_id', 'repositories'),
    ('pull_requests', 'migration_id', 'migrations')
  ) AS baseline(child_table, child_column, parent_table) LOOP
    rel := to_regclass(format('public.%I', spec.child_table));
    parent_rel := to_regclass(format('public.%I', spec.parent_table));
    SELECT ARRAY[a.attnum] INTO keys FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = rel AND a.attname = spec.child_column AND NOT a.attisdropped;
    SELECT ARRAY[a.attnum] INTO parent_keys FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = parent_rel AND a.attname = 'id' AND NOT a.attisdropped;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = rel AND c.contype = 'f' AND c.confrelid = parent_rel
        AND c.conkey = keys AND c.confkey = parent_keys AND c.convalidated
        AND NOT c.condeferrable AND c.confdeltype = 'c'
        AND c.confupdtype = 'a' AND c.confmatchtype = 's'
    ) THEN
      RAISE EXCEPTION 'PG01_BASELINE_FK_INVALID: %.%', spec.child_table, spec.child_column;
    END IF;
  END LOOP;

  -- Install only the composite unique constraints needed by the new FKs.
  FOR spec IN SELECT * FROM (VALUES
    ('scans', 'apiproof_scans_id_repository_unique'),
    ('findings', 'apiproof_findings_id_repository_unique'),
    ('migrations', 'apiproof_migrations_id_repository_unique')
  ) AS uniques(table_name, constraint_name) LOOP
    rel := to_regclass(format('public.%I', spec.table_name));
    SELECT ARRAY[
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'id' AND NOT attisdropped),
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'repository_id' AND NOT attisdropped)
    ] INTO keys;
    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conrelid = rel AND c.conname = spec.constraint_name),
           EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
                   WHERE c.conrelid = rel AND c.conname = spec.constraint_name
                     AND c.contype IN ('u','p') AND c.conkey = keys AND c.convalidated
                     AND NOT c.condeferrable AND i.indisvalid AND i.indisready AND i.indisunique AND i.indimmediate),
           EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
                   WHERE c.conrelid = rel AND c.contype IN ('u','p') AND c.conkey = keys AND c.convalidated
                     AND NOT c.condeferrable AND i.indisvalid AND i.indisready AND i.indisunique AND i.indimmediate)
      INTO named_exists, named_matches, matching_exists;
    IF named_exists AND NOT named_matches THEN
      RAISE EXCEPTION 'PG01_CONFLICTING_CONSTRAINT: %.%', spec.table_name, spec.constraint_name;
    END IF;
    IF NOT matching_exists THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I UNIQUE (id, repository_id)', spec.table_name, spec.constraint_name);
    END IF;
  END LOOP;

  -- Fully validated composite FKs prevent mismatches on INSERT and UPDATE,
  -- even for two repositories belonging to the same workspace. Preserve CASCADE.
  FOR spec IN SELECT * FROM (VALUES
    ('findings', 'scan_id', 'scans', 'apiproof_findings_scan_repository_fk'),
    ('migrations', 'finding_id', 'findings', 'apiproof_migrations_finding_repository_fk'),
    ('pull_requests', 'migration_id', 'migrations', 'apiproof_pull_requests_migration_repository_fk')
  ) AS links(child_table, child_column, parent_table, constraint_name) LOOP
    rel := to_regclass(format('public.%I', spec.child_table));
    parent_rel := to_regclass(format('public.%I', spec.parent_table));
    SELECT ARRAY[
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = spec.child_column AND NOT attisdropped),
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'repository_id' AND NOT attisdropped)
    ] INTO keys;
    SELECT ARRAY[
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = parent_rel AND attname = 'id' AND NOT attisdropped),
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = parent_rel AND attname = 'repository_id' AND NOT attisdropped)
    ] INTO parent_keys;
    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conrelid = rel AND c.conname = spec.constraint_name),
           EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                   WHERE c.conrelid = rel AND c.conname = spec.constraint_name AND c.contype = 'f'
                     AND c.confrelid = parent_rel AND c.conkey = keys AND c.confkey = parent_keys
                     AND c.convalidated AND NOT c.condeferrable AND c.confdeltype = 'c'
                     AND c.confupdtype = 'a' AND c.confmatchtype = 's'),
           EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                   WHERE c.conrelid = rel AND c.contype = 'f' AND c.confrelid = parent_rel
                     AND c.conkey = keys AND c.confkey = parent_keys AND c.convalidated
                     AND NOT c.condeferrable AND c.confdeltype = 'c' AND c.confupdtype = 'a' AND c.confmatchtype = 's')
      INTO named_exists, named_matches, matching_exists;
    IF named_exists AND NOT named_matches THEN
      RAISE EXCEPTION 'PG01_CONFLICTING_CONSTRAINT: %.%', spec.child_table, spec.constraint_name;
    END IF;
    IF NOT matching_exists THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I, repository_id) REFERENCES public.%I (id, repository_id) ON DELETE CASCADE',
        spec.child_table, spec.constraint_name, spec.child_column, spec.parent_table);
    END IF;
  END LOOP;
END $pg01$;

-- Remove ambient default access before enabling table policies. The concrete
-- application role grants must be supplied by the database owner; PUBLIC must
-- not retain access to tenant-owned tables.
REVOKE ALL ON TABLE
  workspaces,
  workspace_members,
  github_installations,
  github_scan_requests,
  repositories,
  scans,
  findings,
  migrations,
  pull_requests,
  workspace_subscriptions,
  workspace_usage
FROM PUBLIC;

-- RLS is enabled only where the current schema has an explicit tenant key or
-- an unambiguous workspace relationship. OAuth/session/token tables are not
-- covered by these workspace policies and require separate account policies.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'workspaces', 'workspace_members', 'github_installations',
    'github_scan_requests', 'repositories', 'scans', 'findings', 'migrations',
    'pull_requests', 'workspace_subscriptions',
    'workspace_usage'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
    END IF;
  END LOOP;
END $$;

-- A policy on workspace_members cannot query workspace_members directly: that
-- would recurse through RLS. This owner-run helper is deliberately isolated,
-- has a fixed search_path, and must be granted only to the reviewed app role.
CREATE SCHEMA IF NOT EXISTS apiproof_security;
REVOKE ALL ON SCHEMA apiproof_security FROM PUBLIC;
CREATE OR REPLACE FUNCTION apiproof_security.has_explicit_membership(p_user_id text, p_workspace_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.workspace_members wm
    WHERE wm.workspace_id = p_workspace_id
      AND wm.user_id = p_user_id
  )
$$;
REVOKE ALL ON FUNCTION apiproof_security.has_explicit_membership(text, text) FROM PUBLIC;

-- The opaque session identifier is issued by the application and verified
-- against the current session row, expiry and membership under the function
-- owner. Raw user/workspace GUCs are not an identity provider.
CREATE OR REPLACE FUNCTION apiproof_security.has_session_membership(p_session_id text, p_user_id text, p_workspace_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.sessions s
    JOIN public.workspace_members wm ON wm.workspace_id = p_workspace_id AND wm.user_id = s.user_id
    WHERE s.id = p_session_id
      AND s.user_id = p_user_id
      AND s.expires_at::timestamptz > CURRENT_TIMESTAMP
  )
$$;
REVOKE ALL ON FUNCTION apiproof_security.has_session_membership(text, text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION apiproof_security.has_workspace_membership()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT apiproof_security.has_session_membership(
    current_setting('app.session_id', true),
    current_setting('app.user_id', true),
    current_setting('app.workspace_id', true)
  )
$$;
REVOKE ALL ON FUNCTION apiproof_security.has_workspace_membership() FROM PUBLIC;

-- Indirect repository-owned tables use this owner-run helper rather than
-- querying workspace_members from inside a policy. Direct policy subqueries
-- against another RLS-protected table can recurse and fail closed even for a
-- legitimate member.
CREATE OR REPLACE FUNCTION apiproof_security.has_repository_access(p_repository_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.repositories r
    WHERE r.id = p_repository_id
      AND r.workspace_id = current_setting('app.workspace_id', true)
      AND apiproof_security.has_workspace_membership()
  )
$$;
REVOKE ALL ON FUNCTION apiproof_security.has_repository_access(text) FROM PUBLIC;

-- Membership is the source of workspace authorization. These policies use the
-- transaction-local context established by the server-side adapter helper.
DO $$
BEGIN
  IF to_regclass('public.workspaces') IS NOT NULL THEN
    EXECUTE $policy$
      CREATE POLICY apiproof_workspaces_member ON public.workspaces
      FOR ALL
      USING (id = current_setting('app.workspace_id', true)
             AND apiproof_security.has_workspace_membership())
      WITH CHECK (id = current_setting('app.workspace_id', true)
                  AND apiproof_security.has_workspace_membership())
    $policy$;
  END IF;

  IF to_regclass('public.workspace_members') IS NOT NULL THEN
    EXECUTE $policy$
      CREATE POLICY apiproof_workspace_members_member ON public.workspace_members
      FOR ALL
      USING (workspace_id = current_setting('app.workspace_id', true)
             AND apiproof_security.has_workspace_membership())
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                  AND apiproof_security.has_workspace_membership())
    $policy$;
  END IF;
END $$;

-- Direct workspace-keyed tables.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'github_installations', 'github_scan_requests', 'workspace_subscriptions',
    'workspace_usage'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      EXECUTE format($policy$
        CREATE POLICY apiproof_%1$I_member ON public.%1$I
        FOR ALL
        USING (workspace_id = current_setting('app.workspace_id', true)
               AND apiproof_security.has_workspace_membership())
        WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                    AND apiproof_security.has_workspace_membership())
      $policy$, table_name);
    END IF;
  END LOOP;
END $$;

-- Indirect repository-owned tables. The repository workspace must agree with
-- the active context for every read and write.
DO $$
DECLARE
  table_name text;
BEGIN
  IF to_regclass('public.repositories') IS NOT NULL THEN
    EXECUTE $policy$
      CREATE POLICY apiproof_repositories_member ON public.repositories
      FOR ALL
      USING (workspace_id = current_setting('app.workspace_id', true)
             AND apiproof_security.has_workspace_membership())
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                  AND apiproof_security.has_workspace_membership())
    $policy$;
  END IF;

  FOREACH table_name IN ARRAY ARRAY[
    'scans', 'findings', 'migrations', 'pull_requests'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      EXECUTE format($policy$
        CREATE POLICY apiproof_%1$I_member ON public.%1$I
        FOR ALL
        USING (apiproof_security.has_repository_access(%1$I.repository_id))
        WITH CHECK (apiproof_security.has_repository_access(%1$I.repository_id))
      $policy$, table_name);
    END IF;
  END LOOP;
END $$;

-- Risk assessments and triage events are append-only from the application
-- role. Suppressions may be inserted and revoked, but never deleted. Keep
-- these policies separate from the broad repository-owned FOR ALL policy so
-- audit records cannot accidentally gain UPDATE/DELETE access.
DO $$
BEGIN
  IF to_regclass('public.finding_risk_assessments') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_risk_assessments' AND policyname = 'apiproof_finding_risk_assessments_select') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_risk_assessments_select ON public.finding_risk_assessments
        FOR SELECT USING (workspace_id = current_setting('app.workspace_id', true)
                          AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_risk_assessments' AND policyname = 'apiproof_finding_risk_assessments_insert') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_risk_assessments_insert ON public.finding_risk_assessments
        FOR INSERT WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                               AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
  END IF;

  IF to_regclass('public.finding_triage_events') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_triage_events' AND policyname = 'apiproof_finding_triage_events_select') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_triage_events_select ON public.finding_triage_events
        FOR SELECT USING (workspace_id = current_setting('app.workspace_id', true)
                          AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_triage_events' AND policyname = 'apiproof_finding_triage_events_insert') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_triage_events_insert ON public.finding_triage_events
        FOR INSERT WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                               AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
  END IF;

  IF to_regclass('public.finding_suppressions') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_suppressions' AND policyname = 'apiproof_finding_suppressions_select') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_suppressions_select ON public.finding_suppressions
        FOR SELECT USING (workspace_id = current_setting('app.workspace_id', true)
                          AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_suppressions' AND policyname = 'apiproof_finding_suppressions_insert') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_suppressions_insert ON public.finding_suppressions
        FOR INSERT WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                               AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'finding_suppressions' AND policyname = 'apiproof_finding_suppressions_update') THEN
      EXECUTE $policy$
        CREATE POLICY apiproof_finding_suppressions_update ON public.finding_suppressions
        FOR UPDATE USING (workspace_id = current_setting('app.workspace_id', true)
                          AND apiproof_security.has_repository_access(repository_id))
        WITH CHECK (workspace_id = current_setting('app.workspace_id', true)
                    AND apiproof_security.has_repository_access(repository_id))
      $policy$;
    END IF;
  END IF;
END $$;

-- Activity and billing webhook rows are workspace-scoped only after their
-- schema is confirmed. Do not create policies for global auth or migration
-- ledger tables in this candidate.
COMMIT;
