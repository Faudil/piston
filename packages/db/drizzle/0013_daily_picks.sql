CREATE TABLE "daily_pick_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"day" text NOT NULL,
	"runs" integer DEFAULT 1 NOT NULL,
	"queries" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_picks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"day" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"source" text NOT NULL,
	"snippet" text DEFAULT '' NOT NULL,
	"published_date" text,
	"score" integer NOT NULL,
	"reason" text NOT NULL,
	"feedback" text,
	"problem" text,
	"feedback_at" timestamp with time zone,
	"offer_id" uuid
);
--> statement-breakpoint
CREATE TABLE "job_posting_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"url" text NOT NULL,
	"open" boolean,
	"reason" text,
	"checked_at" timestamp with time zone NOT NULL,
	CONSTRAINT "job_posting_checks_url_unique" UNIQUE("url")
);
--> statement-breakpoint
CREATE TABLE "job_search_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"key" text NOT NULL,
	"query" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"results" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "job_search_cache_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "daily_picks_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_pick_runs" ADD CONSTRAINT "daily_pick_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_picks" ADD CONSTRAINT "daily_picks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_picks" ADD CONSTRAINT "daily_picks_offer_id_job_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."job_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "daily_pick_runs_user_day" ON "daily_pick_runs" USING btree ("user_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "daily_picks_user_url" ON "daily_picks" USING btree ("user_id","url");--> statement-breakpoint
CREATE INDEX "daily_picks_user_day_idx" ON "daily_picks" USING btree ("user_id","day");