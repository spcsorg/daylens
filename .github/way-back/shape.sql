-- What the live database has and the sample firm doesn't: an admin of the whole firm, someone who left, and a second firm without work.
UPDATE members SET role = 'admin', admin_scope = 'org', approver_id = NULL WHERE name = 'Aoife Byrne';
UPDATE members SET status = 'deactivated' WHERE name = 'Wen Liu';
WITH firm AS (
  INSERT INTO orgs (name, short_name, domains, policy, retention) SELECT 'Empty Firm', 'Empty', '{empty.example}', policy, retention FROM orgs LIMIT 1 RETURNING id
)
INSERT INTO members (org_id, email, name, title, role, status) SELECT id, 'owner@empty.example', 'Empty Owner', '', 'owner', 'active' FROM firm;
INSERT INTO leave (org_id, member_id, type, starts_on, ends_on) SELECT org_id, id, 'Annual leave', current_date - 10, current_date - 8 FROM members WHERE name = 'Grace Mukamana';
INSERT INTO audit_log (org_id, actor_id, action, target) SELECT org_id, id, 'org.policy_changed', 'org:' || org_id FROM members WHERE name = 'Paul Mwangi';
