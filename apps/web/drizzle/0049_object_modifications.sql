CREATE TABLE "game_modifications" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "game_modifications_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
CREATE TABLE "game_score_modifications" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "game_score_modifications_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
CREATE TABLE "match_modifications" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "match_modifications_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
CREATE TABLE "tournament_modifications" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "tournament_modifications_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
ALTER TABLE "game_modifications" ADD CONSTRAINT "game_modifications_object_id_games_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_modifications" ADD CONSTRAINT "game_modifications_audit_id_game_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_score_modifications" ADD CONSTRAINT "game_score_modifications_object_id_game_scores_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."game_scores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_score_modifications" ADD CONSTRAINT "game_score_modifications_audit_id_game_score_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_score_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_modifications" ADD CONSTRAINT "match_modifications_object_id_matches_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_modifications" ADD CONSTRAINT "match_modifications_audit_id_match_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."match_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_modifications" ADD CONSTRAINT "tournament_modifications_object_id_tournaments_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_modifications" ADD CONSTRAINT "tournament_modifications_audit_id_tournament_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."tournament_audits"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Only audit inserts nested inside an object write may change live links.
-- A direct import of a historical audit must not activate old corrections.
-- Tag only the fields actually changed by a direct edit. A named actor alone
-- is not enough: automation resets also run on behalf of an admin. Leave
-- older audit rows untouched. The field's existing delta remains authoritative.
CREATE FUNCTION public.mark_admin_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  field_name text;
  decision text;
BEGIN
  IF current_setting('otr.admin_edit', true) IS DISTINCT FROM
     (TG_ARGV[0] || ':' || NEW.reference_id_lock::text) THEN
    RETURN NEW;
  END IF;
  FOR field_name IN SELECT jsonb_object_keys(NEW.changes) LOOP
    IF field_name = ANY (TG_ARGV[1:]) THEN
      -- Null hit counts are intentional edits. Only a nullable override
      -- with its own explicit reset semantics releases a correction.
      decision := CASE WHEN field_name = 'score_override'
                        AND NEW.changes #> '{score_override,newValue}' = 'null'::jsonb
                       THEN 'clear' ELSE 'set' END;
      NEW.changes := jsonb_set(NEW.changes, ARRAY[field_name,'modification'], to_jsonb(decision));
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- One typed foreign key per field, pointing to the exact row inserted by
-- the existing audit trigger. Repeated edits move only their own pointers.
CREATE FUNCTION public.link_admin_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  change record;
BEGIN
  FOR change IN SELECT key, value->>'modification' AS decision
                FROM jsonb_each(NEW.changes) LOOP
    IF change.decision = 'set' THEN
      EXECUTE format(
        'INSERT INTO public.%I (object_id, field, audit_id) VALUES ($1, $2, $3)
         ON CONFLICT (object_id, field) DO UPDATE SET audit_id = excluded.audit_id',
        TG_ARGV[0])
        USING NEW.reference_id_lock, change.key, NEW.id;
    ELSIF change.decision = 'clear' THEN
      EXECUTE format('DELETE FROM public.%I WHERE object_id = $1 AND field = $2', TG_ARGV[0])
        USING NEW.reference_id_lock, change.key;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Links are a projection. Let only audit triggers and parent FK cascades
-- maintain them, so direct writes cannot orphan or redirect a correction.
CREATE FUNCTION public.guard_modification_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Edit the owning object instead of writing % directly', TG_TABLE_NAME;
END;
$$;
--> statement-breakpoint
-- Keep the owning delta intact, including its value after a later correction.
-- Deleting an object can still null its reference_id as usual.
CREATE FUNCTION public.protect_correction_audit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT FROM jsonb_each(OLD.changes) AS delta
    WHERE delta.value->>'modification' IN ('set','clear')
      AND (NEW.changes->delta.key IS DISTINCT FROM delta.value
        OR NEW.reference_id_lock IS DISTINCT FROM OLD.reference_id_lock
        OR NEW.event_id IS DISTINCT FROM OLD.event_id
        OR NEW.action_type IS DISTINCT FROM OLD.action_type)
  ) THEN
    RAISE EXCEPTION 'Cannot rewrite a recorded field correction';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER protect_correction_audit BEFORE UPDATE OF changes, reference_id_lock, event_id, action_type ON tournament_audits
FOR EACH ROW EXECUTE FUNCTION public.protect_correction_audit();
--> statement-breakpoint
CREATE TRIGGER mark_admin_edit BEFORE INSERT ON tournament_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.mark_admin_edit('tournaments', 'rejection_reason', 'name', 'abbreviation', 'forum_url', 'rank_range_lower_bound', 'ruleset', 'lobby_size', 'start_time', 'end_time');
--> statement-breakpoint
CREATE TRIGGER link_admin_edit AFTER INSERT ON tournament_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.link_admin_edit('tournament_modifications');
--> statement-breakpoint
CREATE TRIGGER guard_modification_link BEFORE INSERT OR UPDATE OR DELETE ON tournament_modifications
FOR EACH ROW WHEN (pg_trigger_depth() = 0)
EXECUTE FUNCTION public.guard_modification_link();
--> statement-breakpoint
CREATE TRIGGER protect_correction_audit BEFORE UPDATE OF changes, reference_id_lock, event_id, action_type ON match_audits
FOR EACH ROW EXECUTE FUNCTION public.protect_correction_audit();
--> statement-breakpoint
CREATE TRIGGER mark_admin_edit BEFORE INSERT ON match_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.mark_admin_edit('matches', 'rejection_reason', 'name', 'start_time', 'end_time');
--> statement-breakpoint
CREATE TRIGGER link_admin_edit AFTER INSERT ON match_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.link_admin_edit('match_modifications');
--> statement-breakpoint
CREATE TRIGGER guard_modification_link BEFORE INSERT OR UPDATE OR DELETE ON match_modifications
FOR EACH ROW WHEN (pg_trigger_depth() = 0)
EXECUTE FUNCTION public.guard_modification_link();
--> statement-breakpoint
CREATE TRIGGER protect_correction_audit BEFORE UPDATE OF changes, reference_id_lock, event_id, action_type ON game_audits
FOR EACH ROW EXECUTE FUNCTION public.protect_correction_audit();
--> statement-breakpoint
CREATE TRIGGER mark_admin_edit BEFORE INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.mark_admin_edit('games', 'rejection_reason', 'ruleset', 'scoring_type', 'team_type', 'mods', 'start_time', 'end_time');
--> statement-breakpoint
CREATE TRIGGER link_admin_edit AFTER INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.link_admin_edit('game_modifications');
--> statement-breakpoint
CREATE TRIGGER guard_modification_link BEFORE INSERT OR UPDATE OR DELETE ON game_modifications
FOR EACH ROW WHEN (pg_trigger_depth() = 0)
EXECUTE FUNCTION public.guard_modification_link();
--> statement-breakpoint
CREATE TRIGGER protect_correction_audit BEFORE UPDATE OF changes, reference_id_lock, event_id, action_type ON game_score_audits
FOR EACH ROW EXECUTE FUNCTION public.protect_correction_audit();
--> statement-breakpoint
CREATE TRIGGER mark_admin_edit BEFORE INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.mark_admin_edit('game_scores', 'rejection_reason', 'placement', 'accuracy', 'max_combo', 'stat_great', 'stat_ok', 'stat_meh', 'stat_miss', 'stat_good', 'stat_perfect', 'grade', 'mods', 'team', 'ruleset', 'score_override');
--> statement-breakpoint
CREATE TRIGGER link_admin_edit AFTER INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth() > 0 AND NEW.action_type = 1 AND NEW.action_user_id IS NOT NULL
              AND NEW.reference_id = NEW.reference_id_lock)
EXECUTE FUNCTION public.link_admin_edit('game_score_modifications');
--> statement-breakpoint
CREATE TRIGGER guard_modification_link BEFORE INSERT OR UPDATE OR DELETE ON game_score_modifications
FOR EACH ROW WHEN (pg_trigger_depth() = 0)
EXECUTE FUNCTION public.guard_modification_link();
