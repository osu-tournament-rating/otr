CREATE TABLE "native_mode_restorations" (
	"plan_hash" text NOT NULL,
	"match_id" integer NOT NULL,
	"tournament_id" integer NOT NULL,
	"event_id" bigint NOT NULL,
	"rollback_event_id" bigint,
	"after_hash" text NOT NULL,
	"audits" jsonb NOT NULL,
	"queued_issue" boolean NOT NULL,
	CONSTRAINT "native_mode_restorations_plan_hash_match_id_pk" PRIMARY KEY("plan_hash","match_id")
);
--> statement-breakpoint
ALTER TABLE "native_mode_restorations" ADD CONSTRAINT "native_mode_restorations_event_id_audit_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."audit_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_mode_restorations" ADD CONSTRAINT "native_mode_restorations_rollback_event_id_audit_events_id_fk" FOREIGN KEY ("rollback_event_id") REFERENCES "public"."audit_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_native_mode_restorations_match" ON "native_mode_restorations" USING btree ("match_id");
--> statement-breakpoint
-- Only a successful, audited restoration can retire an old comparison.
-- Keep its audit ID in the new field delta. Compensation restores that
-- exact pointer and marks the reversal even if the match is later merged.
CREATE FUNCTION public.reconcile_native_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  key text := TG_ARGV[0];
  links text := TG_ARGV[1];
  source_id integer;
  operation text := current_setting('otr.native_plan',true);
BEGIN
  IF NEW.changes #>> ARRAY[key,'newValue'] = '0' THEN
    IF current_setting('otr.native_links',true)='on' THEN
      EXECUTE format(
        'DELETE FROM public.%I x USING public.%I a
         WHERE x.object_id=$1 AND x.field=$2 AND a.id=x.audit_id
           AND a.reference_id=x.object_id AND a.reference_id_lock=x.object_id
           AND a.action_type=1 AND a.changes->$2->''newSource''->''value''=''0''::jsonb
           AND a.changes->$2->>''modification'' IN (''conversion'',''preserve'',''refresh'')
           AND NOT EXISTS (SELECT FROM public.%I m WHERE m.object_id=$1 AND m.field=$2)
         RETURNING x.audit_id',links,TG_TABLE_NAME,TG_ARGV[2])
        INTO source_id USING NEW.reference_id_lock,key;
      IF source_id IS NOT NULL THEN
        NEW.changes := jsonb_set(NEW.changes,ARRAY[key,'releasedSourceId'],to_jsonb(source_id));
      END IF;
    END IF;
  ELSE
    NEW.changes := jsonb_set(NEW.changes,ARRAY[key,'nativeRollback'],'true'::jsonb);
    IF current_setting('otr.native_links',true)='on' THEN
      EXECUTE format(
        'SELECT DISTINCT (a.changes->$2->>''releasedSourceId'')::int
         FROM public.%I a JOIN public.native_mode_restorations r ON r.event_id=a.event_id
         WHERE a.reference_id=$1 AND a.changes->$2 ? ''releasedSourceId''
           AND r.plan_hash=$3 AND r.rollback_event_id IS NULL', TG_TABLE_NAME)
        INTO source_id USING NEW.reference_id_lock,key,operation;
      IF source_id IS NOT NULL THEN
        EXECUTE format(
          'INSERT INTO public.%I(object_id,field,audit_id)
           SELECT $1,$2,id FROM public.%I
           WHERE id=$3 AND reference_id=$1 AND reference_id_lock=$1
             AND changes->$2->''newSource''->''value''=''0''::jsonb',links,TG_TABLE_NAME)
          USING NEW.reference_id_lock,key,source_id;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reconcile_native_source BEFORE INSERT ON game_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1
  AND NEW.action_user_id IS NULL AND NEW.changes ? 'team_type'
  AND nullif(current_setting('otr.native_plan',true),'') IS NOT NULL)
EXECUTE FUNCTION public.reconcile_native_source('team_type','game_sources','game_modifications');
--> statement-breakpoint
CREATE TRIGGER reconcile_native_source BEFORE INSERT ON game_score_audits
FOR EACH ROW WHEN (pg_trigger_depth()>0 AND NEW.action_type=1
  AND NEW.action_user_id IS NULL AND NEW.changes ? 'team'
  AND nullif(current_setting('otr.native_plan',true),'') IS NOT NULL)
EXECUTE FUNCTION public.reconcile_native_source('team','game_score_sources','game_score_modifications');
