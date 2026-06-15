-- 029_plan_methodology.sql
-- Audit: which book methodology a plan was built from (koop / pfitzingerAM /
-- pfitzingerFRR), written by buildMacroPlan. Lets us see distribution + debug
-- routing in prod. Additive + nullable (legacy plans stay NULL). The per-week
-- zone mix + sessions are recomputed from the methodology in the window
-- detailer, so no per-week JSONB here.
ALTER TABLE training_plans
  ADD COLUMN IF NOT EXISTS methodology_book_key TEXT;
