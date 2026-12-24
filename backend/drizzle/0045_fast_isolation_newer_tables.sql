-- Tables added since 0031 used the old form of the isolation rule, which reads every ISP's rows
-- and filters them. Same rule, written as a range so it can use the index (see 0031).
DO $$
DECLARE p record;
BEGIN
  FOR p IN
    SELECT c.relname, pol.polname
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnotnull
    WHERE c.relnamespace = 'public'::regnamespace
      AND pg_get_expr(pol.polqual, pol.polrelid) = '(app_rls_bypass() OR (tenant_id = app_current_tenant()))'
  LOOP
    EXECUTE format('ALTER POLICY %I ON %I USING (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi()) WITH CHECK (tenant_id >= app_rls_lo() AND tenant_id <= app_rls_hi())', p.polname, p.relname);
  END LOOP;
END $$;
