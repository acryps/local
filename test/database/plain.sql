-- schema of the 'plain' database, used by the tests of the library
-- every location (eu, us, ap) has the same schema

CREATE TYPE visibility AS ENUM ('public', 'friends', 'private');

--
-- not part of a cohort, every database stores its own rows (serial ids are allowed here)
--
CREATE TABLE country (
	id SERIAL PRIMARY KEY,
	name TEXT NOT NULL
);

--
-- ACCOUNT COHORT: account → album → photo
--
CREATE TABLE account__pointer (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
	target TEXT NOT NULL
);

CREATE TABLE account (
	id UUID PRIMARY KEY REFERENCES account__pointer (id),

	username TEXT NOT NULL,
	bio TEXT,
	score INTEGER,
	settings JSONB,
	created TIMESTAMP WITHOUT TIME ZONE NOT NULL,

	-- direct reference to a table which is not part of a cohort
	country_id INTEGER CONSTRAINT country__accounts REFERENCES country (id),

	-- reference into the own cohort table through its pointer
	invited_by_id UUID CONSTRAINT invited_by__invitees REFERENCES account__pointer (id)
);

CREATE TABLE album (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

	name TEXT NOT NULL,
	visibility visibility NOT NULL,

	account_id UUID NOT NULL CONSTRAINT account__albums REFERENCES account (id)
);

CREATE TABLE photo (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

	caption TEXT,
	data BYTEA,
	taken TIMESTAMP WITHOUT TIME ZONE,

	album_id UUID NOT NULL CONSTRAINT album__photos REFERENCES album (id),

	-- a member referencing another cohort through its pointer
	tagged_id UUID CONSTRAINT tagged__tagged_photos REFERENCES account__pointer (id)
);

--
-- CHAT COHORT: chat → message → reaction
--
CREATE TABLE chat__pointer (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
	target TEXT NOT NULL
);

CREATE TABLE chat (
	id UUID PRIMARY KEY REFERENCES chat__pointer (id),

	title TEXT,
	created TIMESTAMP WITHOUT TIME ZONE NOT NULL,

	from_account_id UUID NOT NULL CONSTRAINT from_account__from_chats REFERENCES account__pointer (id),
	to_account_id UUID NOT NULL CONSTRAINT to_account__to_chats REFERENCES account__pointer (id)
);

CREATE TABLE message (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

	content TEXT NOT NULL,
	sent TIMESTAMP WITHOUT TIME ZONE NOT NULL,

	chat_id UUID NOT NULL CONSTRAINT chat__messages REFERENCES chat (id),
	sender_id UUID NOT NULL CONSTRAINT sender__sent_messages REFERENCES account__pointer (id)
);

CREATE TABLE reaction (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

	emoji TEXT NOT NULL,

	message_id UUID NOT NULL CONSTRAINT message__reactions REFERENCES message (id),
	account_id UUID NOT NULL CONSTRAINT account__reactions REFERENCES account__pointer (id)
);

--
-- views read the local database
--
CREATE VIEW account_directory AS SELECT id, username FROM account;
