-- Release evidence only. First confirm the Supabase project independently.
-- Run through an approved read-only session with psql -X -v ON_ERROR_STOP=1.
-- Contains no connection settings and reads no application rows except the
-- migration ledger. Expression hashes permit comparison without publishing SQL
-- bodies or literals. A separately reviewed schema-only dump is needed to restore.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;

WITH relations AS (
  SELECT c.*, n.nspname AS schema_name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'apiproof_security')
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
), inventory AS (
  SELECT 'server' AS kind, current_database() AS object_name,
    jsonb_build_object('version', current_setting('server_version')) AS detail
  UNION ALL
  SELECT 'ledger', id, jsonb_build_object('name', name, 'applied_at', applied_at)
    FROM public._apiproof_migrations
  UNION ALL
  SELECT 'schema', n.nspname,
    jsonb_build_object('owner', pg_get_userbyid(n.nspowner),
      'acl', COALESCE(n.nspacl, acldefault('n', n.nspowner)))
    FROM pg_namespace n WHERE n.nspname IN ('public', 'apiproof_security')
  UNION ALL
  SELECT 'role', r.rolname,
    jsonb_build_object('superuser', r.rolsuper, 'inherit', r.rolinherit,
      'create_role', r.rolcreaterole, 'create_database', r.rolcreatedb,
      'login', r.rolcanlogin, 'replication', r.rolreplication, 'bypass_rls', r.rolbypassrls)
    FROM pg_roles r
  UNION ALL
  SELECT 'membership', pg_get_userbyid(m.member) || ' -> ' || pg_get_userbyid(m.roleid),
    jsonb_build_object('grantor', pg_get_userbyid(m.grantor), 'admin', m.admin_option,
      'inherit', m.inherit_option, 'set_role', m.set_option)
    FROM pg_auth_members m
  UNION ALL
  SELECT 'default_acl', pg_get_userbyid(d.defaclrole) || '.' ||
      COALESCE(n.nspname, '<global>') || '.' || d.defaclobjtype::text,
    jsonb_build_object('owner', pg_get_userbyid(d.defaclrole),
      'schema', n.nspname, 'object_type', d.defaclobjtype, 'acl', d.defaclacl)
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    WHERE d.defaclnamespace = 0 OR n.nspname IN ('public', 'apiproof_security')
  UNION ALL
  SELECT 'relation', schema_name || '.' || relname,
    jsonb_build_object('kind', relkind, 'owner', pg_get_userbyid(relowner),
      'rls', relrowsecurity, 'forced_rls', relforcerowsecurity,
      'view_md5', CASE WHEN relkind IN ('v', 'm') THEN md5(pg_get_viewdef(oid)) END)
    FROM relations
  UNION ALL
  SELECT 'column', r.schema_name || '.' || r.relname || '.' || a.attname,
    jsonb_build_object('position', a.attnum, 'type', format_type(a.atttypid, a.atttypmod),
      'nullable', NOT a.attnotnull, 'identity', a.attidentity, 'generated', a.attgenerated,
      'default_md5', md5(pg_get_expr(d.adbin, d.adrelid)),
      'grants', a.attacl)
    FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'constraint', r.schema_name || '.' || r.relname || '.' || c.conname,
    jsonb_build_object('kind', c.contype, 'validated', c.convalidated,
      'deferrable', c.condeferrable, 'initially_deferred', c.condeferred,
      'definition', CASE WHEN c.contype IN ('p', 'f', 'u') THEN pg_get_constraintdef(c.oid) END,
      'definition_md5', md5(pg_get_constraintdef(c.oid)))
    FROM relations r JOIN pg_constraint c ON c.conrelid = r.oid
  UNION ALL
  SELECT 'index', r.schema_name || '.' || c.relname,
    jsonb_build_object('table', r.relname, 'unique', i.indisunique, 'valid', i.indisvalid,
      'ready', i.indisready, 'definition_md5', md5(pg_get_indexdef(i.indexrelid)))
    FROM relations r JOIN pg_index i ON i.indrelid = r.oid
    JOIN pg_class c ON c.oid = i.indexrelid
  UNION ALL
  SELECT 'policy', r.schema_name || '.' || r.relname || '.' || p.polname,
    jsonb_build_object('command', p.polcmd, 'permissive', p.polpermissive,
      'roles', ARRAY(SELECT CASE WHEN role_oid = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(role_oid) END
        FROM unnest(p.polroles) AS roles(role_oid) ORDER BY 1),
      'using_md5', md5(pg_get_expr(p.polqual, r.oid)),
      'check_md5', md5(pg_get_expr(p.polwithcheck, r.oid)))
    FROM relations r JOIN pg_policy p ON p.polrelid = r.oid
  UNION ALL
  SELECT 'grant', r.schema_name || '.' || r.relname,
    jsonb_build_object('grantee', CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
      'grantor', pg_get_userbyid(a.grantor), 'privilege', a.privilege_type, 'grantable', a.is_grantable)
    FROM relations r CROSS JOIN LATERAL aclexplode(COALESCE(r.relacl,
      acldefault(CASE WHEN r.relkind = 'S' THEN 'S'::"char" ELSE 'r'::"char" END, r.relowner))) a
  UNION ALL
  SELECT 'function', n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')',
    jsonb_build_object('owner', pg_get_userbyid(p.proowner), 'security_definer', p.prosecdef,
      'definition_md5', md5(pg_get_functiondef(p.oid)),
      'acl', COALESCE(p.proacl, acldefault('f', p.proowner)))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'apiproof_security') AND p.prokind IN ('f', 'p')
  UNION ALL
  SELECT 'trigger', r.schema_name || '.' || r.relname || '.' || t.tgname,
    jsonb_build_object('enabled', t.tgenabled, 'definition_md5', md5(pg_get_triggerdef(t.oid)))
    FROM relations r JOIN pg_trigger t ON t.tgrelid = r.oid
    WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'extension', e.extname, jsonb_build_object('version', e.extversion, 'schema', n.nspname)
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  UNION ALL
  SELECT 'estimated_rows', schemaname || '.' || relname, jsonb_build_object('live_tuples', n_live_tup)
    FROM pg_stat_user_tables WHERE schemaname IN ('public', 'apiproof_security')
)
SELECT kind, object_name, detail FROM inventory ORDER BY kind, object_name, detail;
ROLLBACK;
