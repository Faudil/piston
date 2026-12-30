ALTER TABLE "resumes" ADD COLUMN "search_titles" text[];--> statement-breakpoint
ALTER TABLE "resumes" ADD COLUMN "search_city" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "daily_picks_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "daily_picks_location" text;