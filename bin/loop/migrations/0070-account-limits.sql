-- show-account-usage-limits U2: every usage limit an account's provider reported, as accounts.tsv's 14th column
-- (the compact JSON `account-limits` prints; NULL = unknown).
ALTER TABLE observed_accounts ADD COLUMN limits TEXT;
