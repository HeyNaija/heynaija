-- Find your set (docs/adr/0050). pg_trgm lets search find a school's name spelt a
-- little differently ("Adventis" for "Adventist"). It ships with Postgres's own
-- images (the dev stack's and infra/postgres's) and is a trusted extension, so the
-- database's owner may create it without being a superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "member_orgs" (
	"member_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"site_id" uuid,
	"start_year" smallint NOT NULL,
	"end_year" smallint NOT NULL,
	"left_early" boolean DEFAULT false NOT NULL,
	"findable" text DEFAULT 'only_me' NOT NULL,
	"on_profile" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_orgs_member_id_org_id_pk" PRIMARY KEY("member_id","org_id"),
	CONSTRAINT "member_orgs_years_check" CHECK (start_year <= end_year),
	CONSTRAINT "member_orgs_findable_check" CHECK (findable in ('only_me', 'years', 'org'))
);
--> statement-breakpoint
CREATE TABLE "org_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"search_name" text NOT NULL,
	"short_form" boolean DEFAULT false NOT NULL,
	"from_year" smallint,
	"to_year" smallint,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_names_years_check" CHECK (from_year is null or to_year is null or from_year <= to_year),
	CONSTRAINT "org_names_short_form_check" CHECK (not short_form or (from_year is null and to_year is null))
);
--> statement-breakpoint
CREATE TABLE "org_sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"country" text DEFAULT 'NG' NOT NULL,
	"state" text,
	"lga" text,
	"town" text NOT NULL,
	"landmark" text,
	"from_year" smallint,
	"to_year" smallint,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_sites_state_check" CHECK ((country = 'NG') = (state is not null) and (lga is null or state is not null)),
	CONSTRAINT "org_sites_years_check" CHECK (from_year is null or to_year is null or from_year <= to_year)
);
--> statement-breakpoint
CREATE TABLE "orgs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"kind" text NOT NULL,
	"operating" text DEFAULT 'unknown' NOT NULL,
	"opened_year" smallint,
	"closed_year" smallint,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orgs_slug_unique" UNIQUE("slug"),
	CONSTRAINT "orgs_kind_check" CHECK (kind in ('secondary_school', 'university', 'polytechnic', 'college_of_education')),
	CONSTRAINT "orgs_operating_check" CHECK (operating in ('open', 'closed', 'unknown')),
	CONSTRAINT "orgs_closed_year_check" CHECK (closed_year is null or operating = 'closed'),
	CONSTRAINT "orgs_years_check" CHECK (opened_year is null or closed_year is null or opened_year <= closed_year)
);
--> statement-breakpoint
ALTER TABLE "member_orgs" ADD CONSTRAINT "member_orgs_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_orgs" ADD CONSTRAINT "member_orgs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_orgs" ADD CONSTRAINT "member_orgs_site_id_org_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."org_sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_names" ADD CONSTRAINT "org_names_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_names" ADD CONSTRAINT "org_names_created_by_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_sites" ADD CONSTRAINT "org_sites_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_sites" ADD CONSTRAINT "org_sites_created_by_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orgs" ADD CONSTRAINT "orgs_created_by_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_orgs_org_years_idx" ON "member_orgs" USING btree ("org_id","end_year","start_year");--> statement-breakpoint
CREATE INDEX "org_names_org_idx" ON "org_names" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "org_names_search_idx" ON "org_names" USING gin ("search_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "org_names_created_by_idx" ON "org_names" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "org_sites_org_idx" ON "org_sites" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "org_sites_place_idx" ON "org_sites" USING btree ("country","state","lga");--> statement-breakpoint
CREATE INDEX "org_sites_created_by_idx" ON "org_sites" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "orgs_created_by_idx" ON "orgs" USING btree ("created_by","created_at");