-- End-to-end encryption: public key + password-encrypted private key per user
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS public_key TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS enc_private_key TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS key_salt TEXT;
