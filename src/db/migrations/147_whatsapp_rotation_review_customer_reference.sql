-- A quarantined rotation alert can be located by its opaque keyed reference.
-- No raw BSUID, phone number, contact ID or customer name is retained here.
ALTER TABLE whatsapp_sender_quarantined_events
  ADD COLUMN customer_reference TEXT
  CHECK (customer_reference IS NULL OR
         (customer_reference ~ '^[a-f0-9]{16}$' AND
          starts_with(event_field, 'bsuid_identity_rotation_')));

CREATE INDEX idx_whatsapp_sender_quarantined_customer_reference
  ON whatsapp_sender_quarantined_events (customer_reference)
  WHERE customer_reference IS NOT NULL;
