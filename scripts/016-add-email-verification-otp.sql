-- Migration: Add hashed OTP support and attempt tracking for email verification

CREATE TABLE IF NOT EXISTS user_otps (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  otp_code VARCHAR(6),
  otp_hash VARCHAR(64),
  attempts INT DEFAULT 0,
  expires_at TIMESTAMP NOT NULL,
  is_used BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE user_otps ADD COLUMN IF NOT EXISTS otp_hash VARCHAR(64);
ALTER TABLE user_otps ADD COLUMN IF NOT EXISTS attempts INT DEFAULT 0;
ALTER TABLE user_otps ALTER COLUMN otp_code DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_otps_email ON user_otps (LOWER(email));
