-- Fixed current projection per platform. No message/event history and no raw error text.
ALTER TABLE channel ADD COLUMN business_health jsonb;
ALTER TABLE channel ADD CONSTRAINT channel_business_health_schema CHECK (
  business_health IS NULL OR (
    jsonb_typeof(business_health)='object'
    AND business_health->'schemaVersion'='1'::jsonb
    AND jsonb_typeof(business_health->'revision')='number'
    AND jsonb_typeof(business_health->'authRevision')='number'
    AND jsonb_typeof(business_health->'authLatched')='boolean'
    AND jsonb_typeof(business_health->'generation')='number'
    AND jsonb_typeof(business_health->'sequence')='number'
    AND jsonb_typeof(business_health->'authentication')='string'
    AND jsonb_typeof(business_health->'evidence')='object'
    AND business_health ?& ARRAY['accountId','scope','recovery','textAcceptedAt','voiceAcceptedAt']
    AND (business_health - ARRAY['schemaVersion','revision','generation','accountId','scope','authRevision','authentication','authLatched','sequence','evidence','textAcceptedAt','voiceAcceptedAt','recovery'])='{}'::jsonb
    AND pg_column_size(business_health)<=16384
  ) IS TRUE
);
