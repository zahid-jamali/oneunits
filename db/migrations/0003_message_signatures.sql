-- Message signatures (integrity while the project API key is public).
-- Each user gets an ECDSA P-256 signing key; the private half is stored only after
-- being encrypted with the user's password (same scheme as enc_private_key).
-- Every message row carries its sender's signature.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS sign_public_key TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS enc_sign_private_key TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS signature TEXT;
