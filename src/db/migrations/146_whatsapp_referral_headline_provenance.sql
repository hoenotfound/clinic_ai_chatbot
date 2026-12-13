-- Extend provenance without rewriting existing rows or migration 145.
ALTER TABLE whatsapp_free_entry_referrals
  DROP CONSTRAINT whatsapp_referral_treatment_source_check;
ALTER TABLE whatsapp_free_entry_referrals
  ADD CONSTRAINT whatsapp_referral_treatment_source_check
  CHECK (treatment_source IS NULL OR treatment_source IN ('headline','cache','enriched','conflict'));
