CREATE TABLE "native_mode_publications" (
	"plan_hash" text PRIMARY KEY NOT NULL,
	"snapshot_hash" text NOT NULL,
	"tournament_ids" integer[] NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
