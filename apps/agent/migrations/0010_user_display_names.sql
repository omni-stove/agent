-- The name a registered user goes by on their platform, written in place of their ID where the platform's mention
-- of an ID shows no name (Teams). NULL until they post where the agent reads, or are mentioned there.
ALTER TABLE user_links ADD COLUMN display_name TEXT CHECK (display_name <> '');
