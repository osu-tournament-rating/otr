ALTER TABLE "tournaments" ADD COLUMN "max_roster_size" integer;
--> statement-breakpoint
-- Clearing the optional limit releases its field link. Each edit still
-- appears in the tournament audit with the admin and the previous value.
CREATE FUNCTION public.mark_tournament_roster_limit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('otr.admin_edit',true)='tournaments:' || NEW.reference_id_lock THEN
    NEW.changes := jsonb_set(NEW.changes,'{max_roster_size,modification}',
      CASE WHEN NEW.changes #> '{max_roster_size,newValue}'='null'::jsonb
        THEN '"clear"'::jsonb ELSE '"set"'::jsonb END);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER mark_tournament_roster_limit BEFORE INSERT ON tournament_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.action_user_id IS NOT NULL
   AND NEW.reference_id=NEW.reference_id_lock AND NEW.changes ? 'max_roster_size')
EXECUTE FUNCTION public.mark_tournament_roster_limit();
