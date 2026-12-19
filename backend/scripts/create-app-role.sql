-- Production / Render: create the runtime app role (NOBYPASSRLS) that DATABASE_URL must use.
-- Run once as the database owner (the role behind MIGRATION_DATABASE_URL / Render's default user),
-- connected to the application database (e.g. `netport`).
--
-- Then set:
--   DATABASE_URL           = postgres://netport_app:<password>@…/netport   (runtime, NOBYPASSRLS)
--   MIGRATION_DATABASE_URL = postgres://<owner>:<password>@…/netport       (preDeploy / drizzle only)
--
-- Mirror of backend/docker/initdb/01-app-role.sql (local docker).
-- Replace CHANGE_ME with a strong password; store it only in the Render dashboard.
-- Replace netport below if your database name differs.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    CREATE ROLE netport_app LOGIN PASSWORD 'CHANGE_ME'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

GRANT CONNECT ON DATABASE netport TO netport_app;
GRANT USAGE ON SCHEMA public TO netport_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO netport_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO netport_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO netport_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO netport_app;

-- Verify (expect rolbypassrls = false):
--   SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'netport_app';
