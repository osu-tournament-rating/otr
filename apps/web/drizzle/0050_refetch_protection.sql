CREATE TABLE "game_score_sources" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "game_score_sources_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
CREATE TABLE "game_sources" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "game_sources_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
CREATE TABLE "legacy_refetches" (
	"match_id" integer PRIMARY KEY NOT NULL,
	"pending" jsonb
);
--> statement-breakpoint
CREATE TABLE "match_sources" (
	"object_id" integer NOT NULL,
	"field" text NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "match_sources_object_id_field_pk" PRIMARY KEY("object_id","field")
);
--> statement-breakpoint
CREATE TABLE "moved_scores" (
	"score_id" integer PRIMARY KEY NOT NULL,
	"osu_game_id" bigint NOT NULL,
	"audit_id" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "removed_games" (
	"match_id" integer NOT NULL,
	"osu_id" bigint NOT NULL,
	"destination_game_id" integer,
	"audit_id" integer NOT NULL,
	CONSTRAINT "removed_games_match_id_osu_id_pk" PRIMARY KEY("match_id","osu_id")
);
--> statement-breakpoint
CREATE TABLE "removed_scores" (
	"match_id" integer NOT NULL,
	"osu_game_id" bigint NOT NULL,
	"player_id" integer NOT NULL,
	"audit_id" integer NOT NULL,
	CONSTRAINT "removed_scores_match_id_osu_game_id_player_id_pk" PRIMARY KEY("match_id","osu_game_id","player_id")
);
--> statement-breakpoint
ALTER TABLE "game_score_sources" ADD CONSTRAINT "game_score_sources_object_id_game_scores_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."game_scores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_score_sources" ADD CONSTRAINT "game_score_sources_audit_id_game_score_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_score_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sources" ADD CONSTRAINT "game_sources_object_id_games_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_sources" ADD CONSTRAINT "game_sources_audit_id_game_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_refetches" ADD CONSTRAINT "legacy_refetches_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_sources" ADD CONSTRAINT "match_sources_object_id_matches_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_sources" ADD CONSTRAINT "match_sources_audit_id_match_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."match_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moved_scores" ADD CONSTRAINT "moved_scores_score_id_game_scores_id_fk" FOREIGN KEY ("score_id") REFERENCES "public"."game_scores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moved_scores" ADD CONSTRAINT "moved_scores_audit_id_game_score_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_score_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_games" ADD CONSTRAINT "removed_games_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_games" ADD CONSTRAINT "removed_games_destination_game_id_games_id_fk" FOREIGN KEY ("destination_game_id") REFERENCES "public"."games"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_games" ADD CONSTRAINT "removed_games_audit_id_game_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_scores" ADD CONSTRAINT "removed_scores_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_scores" ADD CONSTRAINT "removed_scores_audit_id_game_score_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."game_score_audits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_removed_games_destination" ON "removed_games" USING btree ("destination_game_id");
--> statement-breakpoint
-- There is no complete history for old submissions. Compare their first
-- payload under lock. An unexplained difference is not an admin correction.
INSERT INTO legacy_refetches(match_id)
SELECT m.id FROM matches m WHERE m.data_fetch_status = 2 OR m.start_time IS NOT NULL
  OR EXISTS (SELECT FROM games g WHERE g.match_id=m.id)
  OR m.id IN (SELECT (a.changes #>> '{match_id,originalValue}')::integer
              FROM game_audits a WHERE a.action_type=2 AND a.changes ? 'match_id');
--> statement-breakpoint
-- The field lists below are the intersection of writable admin fields and
-- osu! inputs. Placement, rejection reasons and score overrides have no
-- source in these payloads. No matching source row means unknown, even if
-- the value before an edit was null.
CREATE FUNCTION public.reconcile_refetch() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  prefix text := TG_ARGV[0];
  restoring boolean := current_setting('otr.admin_edit',true) = TG_TABLE_NAME || ':' || OLD.id
    AND nullif(current_setting('otr.restore_fields',true),'') IS NOT NULL;
  fields jsonb;
  prior jsonb;
  incoming jsonb;
  patch jsonb := '{}';
  deltas jsonb := '{}';
  key text;
  source jsonb;
  previous jsonb;
  actor integer;
  observation integer;
  corrected jsonb;
BEGIN
  IF restoring THEN
    actor := public.resolve_audit_user_id();
    IF actor IS NULL THEN RAISE EXCEPTION 'Missing correction actor'; END IF;
  ELSIF current_setting('otr.refetch',true) IS DISTINCT FROM 'on' THEN
    RETURN NEW;
  END IF;

  EXECUTE format(
    'SELECT jsonb_object_agg(field, changes->field->''newSource'')
       FROM public.%1$I s JOIN public.%2$I a ON a.id=s.audit_id
      WHERE s.object_id=$1', prefix || '_sources',prefix || '_audits')
    INTO prior USING OLD.id;
  prior := coalesce(prior,'{}');
  IF restoring THEN
    fields := current_setting('otr.restore_fields')::jsonb;
  ELSE
    EXECUTE format('SELECT coalesce(jsonb_agg(field),''[]'') FROM public.%I WHERE object_id=$1 AND field=ANY($2)',
      prefix || '_modifications') INTO corrected USING OLD.id,TG_ARGV[1:];
    IF current_setting('otr.first_comparison',true) = 'on' THEN
      fields := to_jsonb(TG_ARGV[1:]);
    ELSE
      IF corrected = '[]' AND prior = '{}' THEN RETURN NEW; END IF;
      fields := corrected || (SELECT coalesce(jsonb_agg(k),'[]') FROM jsonb_object_keys(prior) k);
    END IF;
  END IF;

  previous := to_jsonb(OLD);
  incoming := to_jsonb(NEW);
  FOR key IN SELECT DISTINCT jsonb_array_elements_text(fields) LOOP
    IF restoring THEN
      IF NOT prior ? key OR NOT key = ANY(TG_ARGV[1:]) THEN
        RAISE EXCEPTION 'Unknown refetch field or source: %',key;
      END IF;
      source := prior -> key;
      patch := patch || jsonb_build_object(key,source->'value');
      IF key='mods' THEN patch := patch || jsonb_build_object('lazer_mods',source->'settings'); END IF;
      -- With no effective change the ordinary audit trigger has no delta.
      IF previous->key = source->'value' THEN
        deltas := deltas || jsonb_build_object(key,jsonb_build_object(
          'originalValue',previous->key,'newValue',previous->key,'modification','clear'));
      END IF;
    ELSE
      source := jsonb_build_object('value',incoming->key);
      patch := patch || jsonb_build_object(key,previous->key);
      IF key='mods' THEN
        source := source || jsonb_build_object('settings',incoming->'lazer_mods');
        patch := patch || jsonb_build_object('lazer_mods',previous->'lazer_mods');
      END IF;
      IF prior->key = source THEN CONTINUE; END IF;
      IF NOT corrected ? key AND NOT prior ? key AND previous->key = incoming->key
          AND (key <> 'mods' OR previous->'lazer_mods' = incoming->'lazer_mods') THEN
        CONTINUE;
      END IF;
      deltas := deltas || jsonb_build_object(key, jsonb_build_object(
        'originalValue',previous->key,'newValue',previous->key,
        'modification', CASE WHEN prior ? key THEN 'refresh' ELSE 'preserve' END,
        'originalSource',prior->key,'newSource',source));
    END IF;
  END LOOP;

  IF patch <> '{}' THEN NEW := jsonb_populate_record(NEW,patch); END IF;
  IF deltas <> '{}' THEN
    -- Keep source-only changes in the same event as the effective updates.
    -- The original correction continues to point at the admin's exact edit.
    EXECUTE format('INSERT INTO public.%I
      (event_id,reference_id_lock,reference_id,action_user_id,action_type,changes)
      VALUES (public.resolve_audit_event_id($1),$2,$2,$1,1,$3) RETURNING id',prefix || '_audits')
      INTO observation USING actor,OLD.id,deltas;
    IF NOT coalesce(restoring,false) THEN
      EXECUTE format('INSERT INTO public.%I(object_id,field,audit_id)
        SELECT $1,k,$2 FROM jsonb_object_keys($3) k
        ON CONFLICT(object_id,field) DO UPDATE SET audit_id=excluded.audit_id',prefix || '_sources')
        USING OLD.id,observation,deltas;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Run after mark_admin_edit. A restore is an explicit release, including
-- when osu! has caught up and the effective value stays the same.
CREATE FUNCTION public.release_refetch_field() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  key text;
BEGIN
  IF current_setting('otr.admin_edit',true) = TG_ARGV[0] || ':' || NEW.reference_id_lock
     AND nullif(current_setting('otr.restore_fields',true),'') IS NOT NULL THEN
    FOR key IN SELECT jsonb_array_elements_text(current_setting('otr.restore_fields')::jsonb) LOOP
      IF NEW.changes ? key THEN
        NEW.changes := jsonb_set(NEW.changes,ARRAY[key,'modification'],'"clear"');
        EXECUTE format('DELETE FROM public.%I WHERE object_id=$1 AND field=$2',TG_ARGV[1])
          USING NEW.reference_id_lock,key;
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reconcile_refetch BEFORE UPDATE ON matches
FOR EACH ROW EXECUTE FUNCTION public.reconcile_refetch('match','name','start_time','end_time');
--> statement-breakpoint
CREATE TRIGGER release_refetch_field BEFORE INSERT ON match_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.action_user_id IS NOT NULL)
EXECUTE FUNCTION public.release_refetch_field('matches','match_sources');
--> statement-breakpoint
CREATE TRIGGER guard_source_link BEFORE INSERT OR UPDATE OR DELETE ON match_sources
FOR EACH ROW WHEN (pg_trigger_depth()=0) EXECUTE FUNCTION public.guard_modification_link();
--> statement-breakpoint
CREATE TRIGGER reconcile_refetch BEFORE UPDATE ON games
FOR EACH ROW EXECUTE FUNCTION public.reconcile_refetch('game','ruleset','scoring_type','team_type','mods','start_time','end_time');
--> statement-breakpoint
CREATE TRIGGER release_refetch_field BEFORE INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.action_user_id IS NOT NULL)
EXECUTE FUNCTION public.release_refetch_field('games','game_sources');
--> statement-breakpoint
CREATE TRIGGER guard_source_link BEFORE INSERT OR UPDATE OR DELETE ON game_sources
FOR EACH ROW WHEN (pg_trigger_depth()=0) EXECUTE FUNCTION public.guard_modification_link();
--> statement-breakpoint
CREATE TRIGGER reconcile_refetch BEFORE UPDATE ON game_scores
FOR EACH ROW EXECUTE FUNCTION public.reconcile_refetch('game_score','accuracy','max_combo','stat_great','stat_ok','stat_meh','stat_miss','stat_good','stat_perfect','grade','mods','team','ruleset');
--> statement-breakpoint
CREATE TRIGGER release_refetch_field BEFORE INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.action_user_id IS NOT NULL)
EXECUTE FUNCTION public.release_refetch_field('game_scores','game_score_sources');
--> statement-breakpoint
CREATE TRIGGER guard_source_link BEFORE INSERT OR UPDATE OR DELETE ON game_score_sources
FOR EACH ROW WHEN (pg_trigger_depth()=0) EXECUTE FUNCTION public.guard_modification_link();
--> statement-breakpoint
-- Recalculate the EZ adjustment after reconciliation, before PostgreSQL
-- computes score. The existing score_override guard still takes precedence.
CREATE FUNCTION public.score_effective_mods() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('otr.refetch',true)='on'
     OR (current_setting('otr.admin_edit',true)='game_scores:' || OLD.id AND OLD.mods <> NEW.mods) THEN
    NEW.adjusted_score := CASE WHEN (NEW.mods & 2) <> 0 AND NEW.raw_score <> 0
      THEN round(NEW.raw_score * 1.75)::integer END;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER score_effective_mods BEFORE UPDATE ON game_scores
FOR EACH ROW EXECUTE FUNCTION public.score_effective_mods();
--> statement-breakpoint
-- The score FK removes the move before the deletion audit is inserted.
-- Carry its source through the delete, scoped to this transaction and score.
CREATE FUNCTION public.remember_score_source() RETURNS trigger
LANGUAGE plpgsql AS $remember$
BEGIN
  PERFORM set_config('otr.moved_' || OLD.id,osu_game_id::text,true)
    FROM moved_scores WHERE score_id=OLD.id;
  RETURN OLD;
END;
$remember$;
--> statement-breakpoint
CREATE TRIGGER remember_score_source BEFORE DELETE ON game_scores
FOR EACH ROW WHEN (public.resolve_audit_user_id() IS NOT NULL)
EXECUTE FUNCTION public.remember_score_source();
--> statement-breakpoint
-- Save the source of a moved score once, even across repeated merges.
-- Deleting a child through a parent cascade has no surviving parent here.
CREATE FUNCTION public.track_score_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_id integer := (NEW.changes #>> '{game_id,originalValue}')::integer;
BEGIN
  IF NEW.action_type=1 THEN
    INSERT INTO moved_scores(score_id,osu_game_id,audit_id)
      SELECT NEW.reference_id_lock,osu_id,NEW.id FROM games WHERE id=parent_id
      ON CONFLICT(score_id) DO NOTHING;
  ELSE
    INSERT INTO removed_scores(match_id,osu_game_id,player_id,audit_id)
      SELECT g.match_id,coalesce(nullif(current_setting('otr.moved_' || NEW.reference_id_lock,true),'')::bigint,g.osu_id),
        (NEW.changes #>> '{player_id,originalValue}')::integer,NEW.id
      FROM games g WHERE g.id=parent_id
      ON CONFLICT(match_id,osu_game_id,player_id) DO UPDATE SET audit_id=excluded.audit_id;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER track_score_source AFTER INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type IN (1,2)
  AND NEW.action_user_id IS NOT NULL AND NEW.changes ? 'game_id')
EXECUTE FUNCTION public.track_score_source();
--> statement-breakpoint
CREATE FUNCTION public.track_removed_game() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_id integer := (NEW.changes #>> '{match_id,originalValue}')::integer;
  target integer := nullif(current_setting('otr.merge_into',true),'')::integer;
BEGIN
  IF target IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM games WHERE id=target AND match_id=parent_id) THEN
      RAISE EXCEPTION 'Invalid game merge destination';
    END IF;
  END IF;
  INSERT INTO removed_games(match_id,osu_id,destination_game_id,audit_id)
    SELECT id,(NEW.changes #>> '{osu_id,originalValue}')::bigint,target,NEW.id
    FROM matches WHERE id=parent_id
    ON CONFLICT(match_id,osu_id) DO UPDATE SET
      audit_id=excluded.audit_id,destination_game_id=excluded.destination_game_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER track_removed_game AFTER INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=2 AND NEW.action_user_id IS NOT NULL)
EXECUTE FUNCTION public.track_removed_game();
--> statement-breakpoint
-- A cached value used to restore a correction must be as immutable as
-- the correction itself. Keep 0049's protection for original decisions.
CREATE OR REPLACE FUNCTION public.protect_correction_audit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT FROM jsonb_each(OLD.changes) AS delta
    WHERE delta.value->>'modification' IN ('set','clear','preserve','refresh','conversion')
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
-- The existing converter is still active. Keep its original osu! values
-- on the conversion audit itself, without attributing them to an admin.
CREATE FUNCTION public.track_conversion_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  field_name text := TG_ARGV[0];
BEGIN
  IF TG_WHEN = 'BEFORE' THEN
    NEW.changes := jsonb_set(NEW.changes,ARRAY[field_name],
      (NEW.changes->field_name) || jsonb_build_object(
        'modification','conversion',
        'newSource',jsonb_build_object('value',NEW.changes->field_name->'originalValue')));
    RETURN NEW;
  END IF;
  EXECUTE format('INSERT INTO public.%I(object_id,field,audit_id) VALUES ($1,$2,$3)',TG_ARGV[1])
    USING NEW.reference_id_lock,field_name,NEW.id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER track_conversion_before BEFORE INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.changes ? 'team_type'
  AND current_setting('otr.converting_duels',true)='on')
EXECUTE FUNCTION public.track_conversion_source('team_type','game_sources');
--> statement-breakpoint
CREATE TRIGGER track_conversion_after AFTER INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.changes ? 'team_type'
  AND current_setting('otr.converting_duels',true)='on')
EXECUTE FUNCTION public.track_conversion_source('team_type','game_sources');
--> statement-breakpoint
CREATE TRIGGER track_conversion_before BEFORE INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.changes ? 'team'
  AND current_setting('otr.converting_duels',true)='on')
EXECUTE FUNCTION public.track_conversion_source('team','game_score_sources');
--> statement-breakpoint
CREATE TRIGGER track_conversion_after AFTER INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1 AND NEW.changes ? 'team'
  AND current_setting('otr.converting_duels',true)='on')
EXECUTE FUNCTION public.track_conversion_source('team','game_score_sources');
