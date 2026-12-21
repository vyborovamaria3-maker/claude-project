-- Register the source-side Telegram bot-score contract as shadow evidence.
-- This does not claim classifier calibration or activate the score for decisions.
INSERT INTO model_registry
  (model_id,provider,name,version,task,status,config)
VALUES
  ('tg-author-bot-score','tg','Telegram author bot score transport',
   'source-versioned','bot_score','shadow',
   '{"scope":"author_lifetime","output":"probability","accuracy":"not_validated"}'::jsonb)
ON CONFLICT (model_id) DO NOTHING;

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM model_registry
    WHERE model_id='tg-author-bot-score'
      AND provider='tg'
      AND name='Telegram author bot score transport'
      AND version='source-versioned'
      AND task='bot_score'
  ) THEN
    RAISE EXCEPTION 'tg author bot score model registry identity conflict';
  END IF;
END
$check$;
