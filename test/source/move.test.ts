import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, DbContext } from './managed/plain';
import { Tag, useLocations } from './harness';
import { Fixtures, insertAccountRow, names } from './fixtures';

const { locations, inspector } = useLocations(DbContext, 'plain');
const fixtures = new Fixtures(locations);

/**
 * Account with two albums, one with two photos
 */
const accountWithAlbums = async (location: Tag, username: string) => {
	const account = await fixtures.account(location, username);
	const holidays = await fixtures.album(location, account.id, 'holidays');
	const family = await fixtures.album(location, account.id, 'family');

	const beach = await fixtures.photo(location, account.id, holidays.id, 'beach');
	const mountains = await fixtures.photo(location, account.id, holidays.id, 'mountains');

	return { account, albums: [holidays, family], photos: [beach, mountains] };
};

/**
 * Rows of the cohort of the account, as stored, by table
 */
const cohortRows = async (tag: Tag, accountId: string) => ({
	account: await inspector.query(tag, `SELECT row_to_json(t)::text AS row FROM account t WHERE id = $1`, [accountId]).then(rows => rows.map(row => row.row)),
	album: await inspector.query(tag, `SELECT row_to_json(t)::text AS row FROM album t WHERE account_id = $1 ORDER BY id`, [accountId]).then(rows => rows.map(row => row.row)),
	photo: await inspector.query(tag, `SELECT row_to_json(t)::text AS row FROM photo t WHERE album_id IN (SELECT id FROM album WHERE account_id = $1) ORDER BY id`, [accountId]).then(rows => rows.map(row => row.row))
});

describe('move', () => {
	test('moves the whole cohort from the local database to a remote database', async () => {
		const { account, albums, photos } = await accountWithAlbums('eu', 'alice');
		const before = await cohortRows('eu', account.id);

		await locations.eu.move(account, 'us');

		assert.deepEqual(await cohortRows('us', account.id), before);
		assert.deepEqual(await cohortRows('eu', account.id), { account: [], album: [], photo: [] });

		for (let album of albums) {
			assert.deepEqual(await inspector.storedIn('album', album.id), ['us']);
		}

		for (let photo of photos) {
			assert.deepEqual(await inspector.storedIn('photo', photo.id), ['us']);
		}
	});

	test('points the pointers of the source and the target database to the target', async () => {
		const account = await fixtures.account('eu', 'alice');

		await locations.eu.move(account, 'us');

		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'us', us: 'us' });
	});

	test('moves a cohort between two remote databases, the pointer of the local database becomes stale', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		await fixtures.album('eu', account.id, 'album');

		await locations.eu.move(await locations.eu.sets.account.find(account.id), 'ap');

		assert.deepEqual(await inspector.storedIn('account', account.id), ['ap']);
		assert.equal(await inspector.count('ap', 'album'), 1);
		assert.equal(await inspector.count('us', 'album'), 0);

		// only the databases involved are updated
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'us', us: 'ap', ap: 'ap' });

		assert.equal((await locations.eu.sets.account.find(account.id)).username, 'bob');
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), 'ap');
	});

	test('the moved item remembers its new database', async () => {
		const account = await fixtures.account('eu', 'alice');

		await locations.eu.move(account, 'us');

		account.bio = 'moved';
		await locations.eu.update(account);

		assert.equal((await inspector.query('us', 'SELECT bio FROM account'))[0].bio, 'moved');
	});

	test('a top level item created by hand can be moved', async () => {
		const created = await fixtures.account('eu', 'alice');

		const account = new Account();
		account.id = created.id;

		await locations.eu.move(account, 'ap');

		assert.deepEqual(await inspector.storedIn('account', created.id), ['ap']);
	});

	test('members created after the move are created in the new database', async () => {
		const account = await fixtures.account('eu', 'alice');

		await locations.eu.move(account, 'us');
		const album = await fixtures.album('eu', account.id, 'album');

		assert.deepEqual(await inspector.storedIn('album', album.id), ['us']);
	});

	test('moving to the database storing the cohort changes nothing', async () => {
		const { account } = await accountWithAlbums('eu', 'alice');
		const before = await cohortRows('eu', account.id);

		await locations.eu.move(account, 'eu');

		assert.deepEqual(await cohortRows('eu', account.id), before);
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'eu' });
	});

	test('moving back and forth leaves a single copy', async () => {
		const { account } = await accountWithAlbums('eu', 'alice');
		const before = await cohortRows('eu', account.id);

		await locations.eu.move(account, 'us');
		await locations.eu.move(account, 'ap');
		await locations.eu.move(account, 'eu');

		assert.deepEqual(await cohortRows('eu', account.id), before);
		assert.deepEqual(await cohortRows('us', account.id), { account: [], album: [], photo: [] });
		assert.deepEqual(await cohortRows('ap', account.id), { account: [], album: [], photo: [] });
		// us has not been involved in the last move, it still targets ap
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'eu', us: 'ap', ap: 'eu' });
	});

	test('the moved cohort is read by queries of both databases', async () => {
		const account = await fixtures.account('eu', 'alice');

		await locations.eu.move(account, 'us');

		assert.deepEqual(names(await locations.eu.sets.account.toArrayRemote()), ['alice']);
		assert.deepEqual(await locations.eu.sets.account.toArrayLocal(), []);
		assert.deepEqual(names(await locations.us.sets.account.toArrayLocal()), ['alice']);
	});

	test('moves cohorts with members below members (chat, message, reaction)', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		const chat = await fixtures.chat('eu', alice, bob, 'chat');
		const message = await fixtures.message('eu', chat.id, alice, 'hello');
		await fixtures.reaction('eu', chat.id, message.id, bob, '👍');

		await locations.eu.move(chat, 'ap');

		assert.equal(await inspector.count('ap', 'chat'), 1);
		assert.equal(await inspector.count('ap', 'message'), 1);
		assert.equal(await inspector.count('ap', 'reaction'), 1);
		assert.equal(await inspector.count('eu', 'message'), 0);
		assert.equal(await inspector.count('eu', 'reaction'), 0);

		// the accounts stay in eu
		assert.deepEqual(await inspector.storedIn('account', alice.id), ['eu']);
	});
});

describe('stored values of moved rows', () => {
	test('rows are copied exactly as stored', async () => {
		const id = '11111111-1111-1111-1111-111111111111';

		await insertAccountRow(inspector, 'eu', id, {
			username: `'Zoë 🦊 ''quoted'' \\ backslash'`,
			bio: 'NULL',
			score: '-2147483648',
			settings: `'{"nested": {"list": [1, 2.5, "three", null, true]}, "empty": {}, "unicode": "日本"}'::jsonb`,
			created: `'2026-03-04 05:06:07.123456'`
		});

		await inspector.query('eu', `INSERT INTO album (id, name, visibility, account_id) VALUES ('22222222-2222-2222-2222-222222222222', '', 'friends', $1)`, [id]);
		await inspector.query('eu', `INSERT INTO photo (id, caption, data, taken, album_id) VALUES ('33333333-3333-3333-3333-333333333333', NULL, (SELECT string_agg(set_byte('\\x00'::bytea, 0, n), ''::bytea ORDER BY n) FROM generate_series(0, 255) n), '1999-12-31 23:59:59.999999', '22222222-2222-2222-2222-222222222222')`);

		const before = await cohortRows('eu', id);

		await locations.eu.move(await locations.eu.sets.account.find(id), 'us');

		assert.deepEqual(await cohortRows('us', id), before);

		const [photo] = await inspector.query('us', 'SELECT length(data) AS length, md5(data) AS hash FROM photo');
		const [expected] = await inspector.query('us', `SELECT md5(string_agg(set_byte('\\x00'::bytea, 0, n), ''::bytea ORDER BY n)) AS hash FROM generate_series(0, 255) n`);

		assert.equal(photo.length, 256);
		assert.equal(photo.hash, expected.hash);
	});

	test('timestamps keep their microseconds, which a javascript date would lose', async () => {
		const id = '11111111-1111-1111-1111-111111111111';

		await insertAccountRow(inspector, 'eu', id, { username: `'alice'`, created: `'2026-03-04 05:06:07.123456'` });

		await locations.eu.move(await locations.eu.sets.account.find(id), 'us');

		const [row] = await inspector.query('us', `SELECT created::text AS created FROM account`);

		assert.equal(row.created, '2026-03-04 05:06:07.123456');
	});
});

describe('pointers along a move', () => {
	test('pointers referenced by the cohort are copied to the target database, as they are', async () => {
		const carol = await fixtures.remoteAccount('eu', 'ap', 'carol');
		const inviter = await fixtures.account('eu', 'inviter');

		const alice = await fixtures.account('eu', 'alice', { invitedById: inviter.id });
		const album = await fixtures.album('eu', alice.id, 'album');
		await fixtures.photo('eu', alice.id, album.id, 'tagged', { taggedId: carol.id });

		await locations.eu.move(alice, 'us');

		assert.equal(await inspector.pointer('us', 'account__pointer', carol.id), 'ap');
		assert.equal(await inspector.pointer('us', 'account__pointer', inviter.id), 'eu');

		// us can load the referenced cohorts through the copied pointers
		const photo = await locations.us.sets.photo.single();
		assert.equal((await locations.us.fetch(photo.tagged)).username, 'carol');
		assert.equal((await locations.us.fetch((await locations.us.sets.account.find(alice.id)).invitedBy)).username, 'inviter');
	});

	test('pointers the target database knows already are kept', async () => {
		const carol = await fixtures.remoteAccount('eu', 'ap', 'carol');

		// carol moves on to us, the pointer of eu still targets ap
		await locations.ap.move(await locations.ap.sets.account.find(carol.id), 'us');

		const alice = await fixtures.account('eu', 'alice');
		const album = await fixtures.album('eu', alice.id, 'album');
		await fixtures.photo('eu', alice.id, album.id, 'tagged', { taggedId: carol.id });

		await locations.eu.move(alice, 'us');

		// the stale pointer of eu has not been copied over the pointer of us
		assert.equal(await inspector.pointer('us', 'account__pointer', carol.id), 'us');
	});

	test('a cohort referencing its own pointer takes it along', async () => {
		const alice = await fixtures.account('eu', 'alice');

		alice.invitedById = alice.id;
		await locations.eu.update(alice);

		await locations.eu.move(alice, 'us');

		assert.deepEqual(await inspector.pointers('account__pointer', alice.id), { eu: 'us', us: 'us' });
		assert.equal((await locations.eu.sets.account.find(alice.id)).invitedById, alice.id);
	});

	test('the target database gets pointers to the cohorts referencing the moved one, stored in the source database', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		const chat = await fixtures.chat('eu', alice, bob, 'chat');
		const invitee = await fixtures.account('eu', 'invitee', { invitedById: alice.id });

		await locations.eu.move(alice, 'us');

		assert.equal(await inspector.pointer('us', 'chat__pointer', chat.id), 'eu');
		assert.equal(await inspector.pointer('us', 'account__pointer', invitee.id), 'eu');

		// us can query the chat of alice, which stays in eu
		const moved = await locations.us.sets.account.find(alice.id);

		assert.deepEqual(names(await locations.us.sets.chat.where(chat => chat.fromAccountId == moved.id).toArrayRemote()), ['chat']);
		assert.equal((await locations.us.sets.chat.find(chat.id)).title, 'chat');
	});

	test('the target database gets pointers to the cohorts referencing the moved one from other databases, known by the source database', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const carol = await fixtures.remoteAccount('eu', 'ap', 'carol');

		// a chat stored in ap, eu knows it
		const chat = await fixtures.chat('eu', carol, alice, 'chat');
		await locations.eu.move(chat, 'ap');

		await locations.eu.move(alice, 'us');

		assert.equal(await inspector.pointer('us', 'chat__pointer', chat.id), 'ap');
		assert.equal((await locations.us.sets.chat.find(chat.id)).title, 'chat');
	});

	test('cohorts referencing the moved one from their members get pointers as well (message → chat, reaction → message → chat)', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		const carol = await fixtures.account('eu', 'carol');

		// alice only writes a message in the first chat, and only reacts in the second
		const written = await fixtures.chat('eu', bob, carol, 'written');
		await fixtures.message('eu', written.id, alice, 'hi');

		const reacted = await fixtures.chat('eu', carol, bob, 'reacted');
		const message = await fixtures.message('eu', reacted.id, bob, 'hello');
		await fixtures.reaction('eu', reacted.id, message.id, alice, '❤️');

		const unrelated = await fixtures.chat('eu', bob, carol, 'unrelated');

		await locations.eu.move(alice, 'us');

		assert.equal(await inspector.pointer('us', 'chat__pointer', written.id), 'eu');
		assert.equal(await inspector.pointer('us', 'chat__pointer', reacted.id), 'eu');
		assert.equal(await inspector.pointer('us', 'chat__pointer', unrelated.id), undefined);
	});

	test('pointers to cohorts the target database stores are not overwritten', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		const chat = await fixtures.chat('eu', alice, bob, 'chat');

		await locations.eu.move(chat, 'us');
		await locations.eu.move(alice, 'us');

		assert.deepEqual(await inspector.pointers('chat__pointer', chat.id), { eu: 'us', us: 'us' });
	});
});

describe('interrupted moves', () => {
	test('a fraction of the cohort left in the target database by an interrupted move is replaced', async () => {
		const { account, albums } = await accountWithAlbums('eu', 'alice');
		const before = await cohortRows('eu', account.id);

		// an interrupted move to us: the pointer, the account and an outdated album, no photos
		await inspector.query('us', `INSERT INTO account__pointer (id, target) VALUES ($1, 'eu')`, [account.id]);
		await inspector.query('us', `INSERT INTO account (id, username, created) VALUES ($1, 'outdated', now())`, [account.id]);
		await inspector.query('us', `INSERT INTO album (id, name, visibility, account_id) VALUES ($1, 'outdated', 'private', $2)`, [albums[0].id, account.id]);

		await locations.eu.move(account, 'us');

		assert.deepEqual(await cohortRows('us', account.id), before);
		assert.deepEqual(await cohortRows('eu', account.id), { account: [], album: [], photo: [] });
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'us', us: 'us' });
	});

	test('rows of a fraction which the cohort does not contain anymore are removed', async () => {
		const account = await fixtures.account('eu', 'alice');

		await inspector.query('us', `INSERT INTO account__pointer (id, target) VALUES ($1, 'eu')`, [account.id]);
		await inspector.query('us', `INSERT INTO account (id, username, created) VALUES ($1, 'outdated', now())`, [account.id]);
		await inspector.query('us', `INSERT INTO album (name, visibility, account_id) VALUES ('deleted since', 'private', $1)`, [account.id]);

		await locations.eu.move(account, 'us');

		assert.equal(await inspector.count('us', 'album'), 0);
		assert.equal((await inspector.query('us', 'SELECT username FROM account'))[0].username, 'alice');
	});
});

describe('invalid moves', () => {
	test('only top level entities can be moved', async () => {
		const account = await fixtures.account('eu', 'alice');
		const album = await fixtures.album('eu', account.id, 'album');
		const country = await fixtures.country('eu', 'Switzerland');

		await assert.rejects(locations.eu.move(album, 'us'), /'Album' is not a top level entity, only cohorts can be moved/);
		await assert.rejects(locations.eu.move(country, 'us'), /'Country' is not a top level entity, only cohorts can be moved/);
	});

	test('the target database has to be configured', async () => {
		const account = await fixtures.account('eu', 'alice');

		await assert.rejects(locations.eu.move(account, 'mars'), /No database with tag 'mars' configured/);
		assert.deepEqual(await inspector.storedIn('account', account.id), ['eu']);
	});

	test('the cohort has to be known by the local database', async () => {
		const account = await fixtures.account('us', 'bob');

		await assert.rejects(locations.eu.move(account, 'ap'), /No pointer '.*' found for 'Account' in database 'eu'/);
		assert.deepEqual(await inspector.storedIn('account', account.id), ['us']);
	});
});
