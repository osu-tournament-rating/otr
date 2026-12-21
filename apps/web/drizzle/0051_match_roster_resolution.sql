CREATE TABLE "match_roster_issues" (
	"match_id" integer PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "matches" ADD COLUMN "roster_resolution" jsonb;--> statement-breakpoint
ALTER TABLE "match_roster_issues" ADD CONSTRAINT "match_roster_issues_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- The match trigger already records changes in the transaction's audit
-- event. Tag only explicit roster decisions so 0049 can index them.
CREATE FUNCTION public.mark_roster_resolution() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('otr.admin_edit',true)='matches:' || NEW.reference_id_lock THEN
    NEW.changes := jsonb_set(NEW.changes, '{roster_resolution,modification}',
      CASE WHEN NEW.changes #> '{roster_resolution,newValue}' = 'null'::jsonb
        THEN '"clear"'::jsonb ELSE '"set"'::jsonb END);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER mark_roster_resolution BEFORE INSERT ON match_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1
  AND NEW.action_user_id IS NOT NULL AND NEW.reference_id=NEW.reference_id_lock
  AND NEW.changes ? 'roster_resolution')
EXECUTE FUNCTION public.mark_roster_resolution();
