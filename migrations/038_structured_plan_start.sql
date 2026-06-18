-- Persist the runner's chosen structured-start date on the plan. This makes the
-- start boundary durable across collapsed/in-flight regenerations instead of
-- passing it as a transient background-job argument.

ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS structured_start_date DATE;
