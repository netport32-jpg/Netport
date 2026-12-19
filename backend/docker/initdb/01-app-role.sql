-- Runs once when the Postgres volume is first created (docker-entrypoint-initdb.d).
-- The API connects as netport_app, which cannot bypass row-level security.
-- Migrations run as the owner role (POSTGRES_USER) and grant netport_app its table privileges.
-- Local development only: change this password for any shared environment.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netport_app') THEN
    CREATE ROLE netport_app LOGIN PASSWORD 'netport_app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
