-- Project editors may not see every contributor. Keep their rollups consistent without granting access to them.
CREATE FUNCTION app_project_billing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- Desktop uploads hold FOR SHARE on this firm until their replacement rollups commit.
  PERFORM 1 FROM orgs WHERE id = NEW.org_id FOR NO KEY UPDATE;
  UPDATE daily_rollups SET billable_seconds = CASE WHEN NEW.billable THEN seconds ELSE 0 END
    WHERE org_id = NEW.org_id AND project_id = NEW.id;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_project_billing() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER project_billing AFTER UPDATE OF billable ON projects
  FOR EACH ROW WHEN (OLD.billable IS DISTINCT FROM NEW.billable) EXECUTE FUNCTION app_project_billing();
