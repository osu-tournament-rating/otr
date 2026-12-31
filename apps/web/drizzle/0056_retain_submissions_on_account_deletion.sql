CREATE TABLE "submission_history" (
	"player_id" integer NOT NULL,
	"source" text NOT NULL,
	"submission_id" integer NOT NULL,
	CONSTRAINT "submission_history_player_id_source_submission_id_pk" PRIMARY KEY("player_id","source","submission_id")
);
--> statement-breakpoint
ALTER TABLE "filter_reports" DROP CONSTRAINT "fk_filter_reports_users_user_id";
--> statement-breakpoint
ALTER TABLE "filter_reports" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "submission_history" ADD CONSTRAINT "submission_history_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filter_reports" ADD CONSTRAINT "fk_filter_reports_users_user_id" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Save the submitter before the foreign keys clear the account ID. Keeping
-- these links separate leaves them out of the public tournament and match data.
CREATE FUNCTION public.retain_submission_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.submission_history (player_id, source, submission_id)
  SELECT OLD.player_id, 'filter_reports', id FROM public.filter_reports WHERE user_id = OLD.id
  UNION ALL
  SELECT OLD.player_id, 'tournaments', id FROM public.tournaments WHERE submitted_by_user_id = OLD.id
  UNION ALL
  SELECT OLD.player_id, 'matches', id FROM public.matches WHERE submitted_by_user_id = OLD.id
  UNION ALL
  SELECT OLD.player_id, 'data_reports', id FROM public.data_reports WHERE reporter_user_id = OLD.id
  ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER retain_submission_history BEFORE DELETE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.retain_submission_history();
