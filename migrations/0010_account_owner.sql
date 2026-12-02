-- Who each connected Spotify account belongs to.
--
-- Témoin is to collect for several people (docs/accounts.md, "Toward several
-- people"): the owner and up to four friends, each signed in through Sésame.
-- Before anyone can be shown only their own history (step 2 of that plan),
-- every account must say whose it is. owner_sub is the Sésame subject (the
-- ID token's `sub`) of the person who connected the account.
--
-- NULL means "the instance operator's": every account connected before this
-- migration, and every account of a token or proxy instance, which has one
-- operator and no identity provider to name them. The owner's existing
-- accounts are not attributed here — SQL at boot cannot know a Sésame subject
-- — but by the first `admin` to sign in through Sésame afterwards
-- (claimUnownedAccounts, lib/server/db.ts), the same adoption pattern as the
-- legacy rows of 0005.
--
-- Schema only, one nullable column: nothing is rewritten, nothing collected
-- is touched.
ALTER TABLE accounts ADD COLUMN owner_sub TEXT;

CREATE INDEX idx_accounts_owner ON accounts(owner_sub);
