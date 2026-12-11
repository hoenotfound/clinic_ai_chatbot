-- Existing referral values are deliberately left untouched (NULL provenance).
ALTER TABLE whatsapp_free_entry_referrals
  ADD COLUMN IF NOT EXISTS treatment_source TEXT;
ALTER TABLE whatsapp_free_entry_referrals
  ADD CONSTRAINT whatsapp_referral_treatment_source_check
  CHECK (treatment_source IS NULL OR treatment_source IN ('cache','enriched','conflict'));
