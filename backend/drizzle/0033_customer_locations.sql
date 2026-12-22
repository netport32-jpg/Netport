-- Customer locations for the fibre map and outage grouping by area. A home's point comes from the
-- technician's on-site check-in, the subscriber's phone, or a staff pin (routers don't know it).
-- geohash (precision 7) lets "everyone in this neighbourhood" be a btree prefix scan, no PostGIS.
SELECT set_config('app.bypass_rls','on',false);--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "latitude" double precision;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "longitude" double precision;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "location_accuracy_m" integer;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "location_source" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "located_at" timestamp with time zone;--> statement-breakpoint
-- Standard geohash (same as common/geo.ts, checked by geo.spec.ts). IMMUTABLE so it can back a
-- generated column: the area code can never drift from the coordinates.
CREATE OR REPLACE FUNCTION netport_geohash(lat double precision, lng double precision, prec integer)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $fn$
DECLARE
  base32 constant text := '0123456789bcdefghjkmnpqrstuvwxyz';
  lat_min double precision := -90; lat_max double precision := 90;
  lng_min double precision := -180; lng_max double precision := 180;
  mid double precision; out text := ''; ch integer := 0; nbit integer := 0; even boolean := true;
BEGIN
  IF lat < -90 OR lat > 90 OR lng < -180 OR lng > 180 THEN RETURN NULL; END IF;
  WHILE length(out) < prec LOOP
    IF even THEN
      mid := (lng_min + lng_max) / 2;
      IF lng >= mid THEN ch := ch * 2 + 1; lng_min := mid; ELSE ch := ch * 2; lng_max := mid; END IF;
    ELSE
      mid := (lat_min + lat_max) / 2;
      IF lat >= mid THEN ch := ch * 2 + 1; lat_min := mid; ELSE ch := ch * 2; lat_max := mid; END IF;
    END IF;
    even := NOT even;
    nbit := nbit + 1;
    IF nbit = 5 THEN out := out || substr(base32, ch + 1, 1); nbit := 0; ch := 0; END IF;
  END LOOP;
  RETURN out;
END
$fn$;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "geohash" text GENERATED ALWAYS AS (netport_geohash("latitude", "longitude", 7)) STORED;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "map_node_id" uuid;--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_map_node_id_map_nodes_id_fk";--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_map_node_id_map_nodes_id_fk" FOREIGN KEY ("map_node_id") REFERENCES "public"."map_nodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_location_pair_ck";--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_location_pair_ck" CHECK ((latitude is null) = (longitude is null));--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_lat_ck";--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_lat_ck" CHECK (latitude is null or latitude between -90 and 90);--> statement-breakpoint
ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_lng_ck";--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_lng_ck" CHECK (longitude is null or longitude between -180 and 180);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_tenant_geohash_idx" ON "customers" USING btree ("tenant_id","geohash") WHERE geohash is not null and deleted_at is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customers_map_node_idx" ON "customers" USING btree ("tenant_id","map_node_id") WHERE map_node_id is not null;--> statement-breakpoint
-- Homes a technician already checked in at (the old map pins) keep their point.
UPDATE "customers" c SET
  "latitude" = p.lat, "longitude" = p.lng, "location_accuracy_m" = p.acc,
  "location_source" = 'install', "located_at" = p.at
FROM (
  SELECT DISTINCT ON (j.customer_id) j.customer_id,
    (j.check_in ->> 'lat')::float8 AS lat, (j.check_in ->> 'lng')::float8 AS lng,
    nullif(j.check_in ->> 'accuracyM', '')::float8::int AS acc,
    coalesce(j.arrived_at, j.created_at) AS at
  FROM "jobs" j
  WHERE j.customer_id IS NOT NULL AND j.check_in IS NOT NULL
    AND (j.check_in ->> 'lat')::float8 BETWEEN -90 AND 90 AND (j.check_in ->> 'lng')::float8 BETWEEN -180 AND 180
  ORDER BY j.customer_id, j.created_at DESC
) p
WHERE c."id" = p.customer_id AND c."latitude" IS NULL;
