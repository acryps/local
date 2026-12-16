import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Album, Country, DbContext } from './managed/plain';
import { useLocations } from './harness';
import { Fixtures } from './fixtures';

const { locations, inspector } = useLocations(DbContext, 'plain');
const fixtures = new Fixtures(locations);

const unknownId = '00000000-0000-0000-0000-000000000001';

describe('update', () => {
	test('updates a top level entity in the local database', async () => {
		const account = await fixtures.account('eu', 'alice');

		account.bio = 'updated';
		await locations.eu.update(account);

		assert.equal((await inspector.query('eu', 'SELECT bio FROM account'))[0].bio, 'updated');
	});

	test('updates a top level entity in the remote database storing it', async () => {
		const created = await fixtures.remoteAccount('eu', 'us', 'bob');
		const account = await locations.eu.sets.account.find(created.id);

		account.bio = 'updated';
		await locations.eu.update(account);

		assert.equal((await inspector.query('us', 'SELECT bio FROM account'))[0].bio, 'updated');
	});

	test('a top level entity created by hand is located by its pointer and only the assigned columns are written', async () => {
		const created = await fixtures.remoteAccount('eu', 'ap', 'carol', { bio: 'kept' });

		const account = new Account();
		account.id = created.id;
		account.score = 42;

		await locations.eu.update(account);

		const [row] = await inspector.query('ap', 'SELECT username, bio, score FROM account');

		assert.equal(row.username, 'carol');
		assert.equal(row.bio, 'kept');
		assert.equal(row.score, 42);
	});

	test('an entity returned by update remembers its database', async () => {
		const created = await fixtures.remoteAccount('eu', 'us', 'bob');

		const account = new Account();
		account.id = created.id;
		account.bio = 'first';

		const updated = await locations.eu.update(account);
		updated.bio = 'second';

		// the pointer is not needed anymore
		await inspector.query('eu', 'DELETE FROM account__pointer WHERE id = $1', [created.id]);
		await locations.eu.update(updated);

		assert.equal((await inspector.query('us', 'SELECT bio FROM account'))[0].bio, 'second');
	});

	test('updates a member loaded through the database in the database storing it', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		await fixtures.album('eu', account.id, 'old');

		const [album] = await locations.eu.related((await locations.eu.sets.account.find(account.id)).albums).toArray();

		album.name = 'new';
		await locations.eu.update(album);

		assert.equal((await inspector.query('us', 'SELECT name FROM album'))[0].name, 'new');
	});

	test('updates a member created by hand with the pointer id of its cohort', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		const created = await fixtures.album('eu', account.id, 'old');

		const album = new Album();
		album.id = created.id;
		album.name = 'new';

		await locations.eu.update(account.id, album);

		assert.equal((await inspector.query('us', 'SELECT name FROM album'))[0].name, 'new');
	});

	test('the pointer id overrides the database the member has been loaded from', async () => {
		const account = await fixtures.account('eu', 'alice');
		await fixtures.album('eu', account.id, 'old');

		const album = await locations.eu.sets.album.single();

		// moved after the album has been loaded, the album still remembers eu
		await locations.eu.move(account, 'us');

		album.name = 'new';

		await assert.rejects(locations.eu.update(album), /'album' with id '.*' does not exist in this database/);
		await locations.eu.update(account.id, album);

		assert.equal((await inspector.query('us', 'SELECT name FROM album'))[0].name, 'new');
	});

	test('a member created by hand requires the pointer id of its cohort', async () => {
		const account = await fixtures.account('eu', 'alice');
		const created = await fixtures.album('eu', account.id, 'old');

		const album = new Album();
		album.id = created.id;
		album.name = 'new';

		await assert.rejects(locations.eu.update(album), /'Album' '.*' has not been loaded through database 'eu', the pointer id of its cohort is required/);
	});

	test('rejects an unknown pointer id', async () => {
		const album = new Album();
		album.id = unknownId;
		album.name = 'new';

		await assert.rejects(locations.eu.update(unknownId, album), /No pointer '.*' found for 'Account' in database 'eu'/);
	});

	test('rejects a top level entity the local database has no pointer to', async () => {
		const created = await fixtures.account('us', 'bob');

		const account = new Account();
		account.id = created.id;
		account.bio = 'updated';

		await assert.rejects(locations.eu.update(account), /No pointer '.*' found for 'Account' in database 'eu'/);
	});

	test('updates an entity which is not part of a cohort in the local database', async () => {
		const country = await fixtures.country('eu', 'Swizerland');

		country.name = 'Switzerland';
		await locations.eu.update(country);

		assert.equal((await inspector.query('eu', 'SELECT name FROM country'))[0].name, 'Switzerland');
	});

	test('an entity which is not part of a cohort is always written to the local database', async () => {
		await fixtures.country('us', 'Canada');
		const country = await locations.us.sets.country.single();

		country.name = 'Switzerland';

		// eu has no country with that id
		await assert.rejects(locations.eu.update(country), /'country' with id '1' does not exist in this database/);
	});

	test('updates the stored values exactly', async () => {
		const account = await fixtures.account('eu', 'alice', { bio: 'set', score: 1, settings: { a: 1 } });

		account.bio = null;
		account.score = 0;
		account.settings = { nested: { list: [1, 'two', null] } };
		account.created = new Date('2026-06-15T12:34:56.789Z');

		await locations.eu.update(account);

		const found = await locations.eu.sets.account.find(account.id);

		assert.equal(found.bio, null);
		assert.equal(found.score, 0);
		assert.deepEqual(found.settings, { nested: { list: [1, 'two', null] } });
		assert.equal(found.created.toISOString(), '2026-06-15T12:34:56.789Z');
	});
});

describe('delete', () => {
	test('deletes a top level entity and its pointer from the local database', async () => {
		const account = await fixtures.account('eu', 'alice');

		await locations.eu.delete(account);

		assert.deepEqual(await inspector.storedIn('account', account.id), []);
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), {});
	});

	test('deletes a top level entity and its pointer from the remote database storing it, other pointers are kept until used', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		await locations.eu.delete(await locations.eu.sets.account.find(account.id));

		assert.deepEqual(await inspector.storedIn('account', account.id), []);
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'us' });

		assert.equal(await locations.eu.sets.account.find(account.id), null);
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), {});
	});

	test('a top level entity created by hand is located by its pointer', async () => {
		const created = await fixtures.remoteAccount('eu', 'ap', 'carol');

		const account = new Account();
		account.id = created.id;

		await locations.eu.delete(account);

		assert.deepEqual(await inspector.storedIn('account', created.id), []);
	});

	test('keeps the pointer while rows of other cohorts reference it', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		await fixtures.chat('eu', alice, bob, 'hello');

		await locations.eu.delete(bob);

		assert.deepEqual(await inspector.storedIn('account', bob.id), []);
		assert.equal(await inspector.pointer('eu', 'account__pointer', bob.id), 'eu');
	});

	test('the entities of other cohorts keep referencing a deleted entity, fetching it returns null', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		const chat = await fixtures.chat('eu', alice, bob, 'hello');

		await locations.eu.delete(bob);

		assert.equal(await locations.eu.fetch((await locations.eu.sets.chat.find(chat.id)).toAccount) ?? null, null);
	});

	test('a top level entity with members can not be deleted before its members', async () => {
		const account = await fixtures.account('eu', 'alice');
		const album = await fixtures.album('eu', account.id, 'album');

		await assert.rejects(locations.eu.delete(account), /foreign key/);
		assert.deepEqual(await inspector.storedIn('account', account.id), ['eu']);

		await locations.eu.delete(account.id, album);
		await locations.eu.delete(account);

		assert.deepEqual(await inspector.storedIn('account', account.id), []);
	});

	test('deletes a member loaded through the database from the database storing it', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		const created = await fixtures.album('eu', account.id, 'album');

		const album = await locations.eu.sets.album.find(account.id, created.id);
		await locations.eu.delete(album);

		assert.deepEqual(await inspector.storedIn('album', created.id), []);
		assert.equal(await inspector.pointer('us', 'account__pointer', account.id), 'us');
	});

	test('deletes a member created by hand with the pointer id of its cohort', async () => {
		const account = await fixtures.remoteAccount('eu', 'ap', 'carol');
		const created = await fixtures.album('eu', account.id, 'album');

		const album = new Album();
		album.id = created.id;

		await locations.eu.delete(account.id, album);

		assert.deepEqual(await inspector.storedIn('album', created.id), []);
	});

	test('a member created by hand requires the pointer id of its cohort', async () => {
		const account = await fixtures.account('eu', 'alice');
		const created = await fixtures.album('eu', account.id, 'album');

		const album = new Album();
		album.id = created.id;

		await assert.rejects(locations.eu.delete(album), /has not been loaded through database 'eu', the pointer id of its cohort is required/);
		assert.deepEqual(await inspector.storedIn('album', created.id), ['eu']);
	});

	test('rejects an entity which does not exist', async () => {
		const account = await fixtures.account('eu', 'alice');

		const album = new Album();
		album.id = unknownId;

		await assert.rejects(locations.eu.delete(account.id, album), /'album' with id '.*' does not exist in this database/);
	});

	test('deletes an entity which is not part of a cohort from the local database', async () => {
		const country = await fixtures.country('eu', 'Switzerland');

		await locations.eu.delete(country);

		assert.equal(await inspector.count('eu', 'country'), 0);
	});

	test('an entity which is not part of a cohort is deleted from the local database only', async () => {
		await fixtures.country('eu', 'Switzerland');
		await fixtures.country('us', 'Canada');

		const country = new Country();
		country.id = 1;

		await locations.us.delete(country);

		assert.equal(await inspector.count('eu', 'country'), 1);
		assert.equal(await inspector.count('us', 'country'), 0);
	});

	test('a deleted cohort can not be found, updated or moved', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		const found = await locations.eu.sets.account.find(account.id);

		await locations.eu.delete(found);

		assert.equal(await locations.eu.sets.account.find(account.id), null);
		await assert.rejects(locations.eu.move(account, 'ap'), /No pointer/);

		const stale = new Account();
		stale.id = account.id;
		stale.bio = 'updated';

		await assert.rejects(locations.eu.update(stale), /No pointer/);
	});
});
