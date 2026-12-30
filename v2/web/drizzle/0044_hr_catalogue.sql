-- My week has its own assignment-scoped function. HR never needs the dashboard catalogue.
CREATE POLICY hr_catalogue ON clients AS RESTRICTIVE FOR SELECT TO daylens_app USING (NOT app_hr());
