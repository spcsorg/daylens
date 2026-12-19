-- Owners set how long activity and approved timesheets are kept, through the existing owner_update policy on orgs.
GRANT UPDATE (retention) ON orgs TO daylens_app;
