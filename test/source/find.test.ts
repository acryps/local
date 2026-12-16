import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DbContext } from './managed/plain';
import { useLocations } from './harness';
import { Fixtures } from './fixtures';

const { locations, inspector } = useLocations(DbContext, 'plain');
const fixtures = new Fixtures(locations);

const unknownId = '00000000-0000-0000-0000-000000000001';

describe('find top level entities', () => {
	test('finds an entity stored in the local database', async () => {
		const account = await fixtures.account('eu', 'alice');
		const found = await locations.eu.sets.account.find(account.id);

		assert.equal(found.id, account.id);
		assert.equal(found.username, 'alice');
	});

	test('finds an entity stored in a remote database through its pointer', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		const found = await locations.eu.sets.account.find(account.id);

		assert.equal(found.username, 'bob');
	});

	test('returns null for an unknown id', async () => {
		assert.equal(await locations.eu.sets.account.find(unknownId), null);
	});

	test('returns null for an entity of another database which the local database does not know', async () => {
		const account = await fixtures.account('us', 'bob');

		assert.equal(await locations.eu.sets.account.find(account.id), null);
		assert.equal((await locations.us.sets.account.find(account.id)).username, 'bob');
	});

	test('the database which created and moved an entity, and the one storing it, can find it, a third one can not', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		assert.ok(await locations.eu.sets.account.find(account.id));
		assert.ok(await locations.us.sets.account.find(account.id));
		assert.equal(await locations.ap.sets.account.find(account.id), null);
	});
});

describe('find cohort members', () => {
	test('finds a member stored in the local database by the pointer of its cohort', async () => {
		const account = await fixtures.account('eu', 'alice');
		const album = await fixtures.album('eu', account.id, 'holidays');

		const found = await locations.eu.sets.album.find(account.id, album.id);

		assert.equal(found.name, 'holidays');
	});

	test('finds a member stored in a remote database by the pointer of its cohort', async () => {
		const account = await fixtures.remoteAccount('eu', 'ap', 'carol');
		const album = await fixtures.album('eu', account.id, 'holidays');
		const photo = await fixtures.photo('eu', account.id, album.id, 'beach');

		const found = await locations.eu.sets.photo.find(account.id, photo.id);

		assert.equal(found.caption, 'beach');
	});

	test('returns null for an unknown pointer id', async () => {
		assert.equal(await locations.eu.sets.album.find(unknownId, unknownId), null);
	});

	// find returns null when the pointer is unknown, but undefined (from vlquery) when the pointer is known and the row is not found
	test('returns nothing for an unknown member id', async () => {
		const account = await fixtures.account('eu', 'alice');

		assert.equal(await locations.eu.sets.album.find(account.id, unknownId) ?? null, null);
	});

	test('returns nothing for a member of another cohort, the member is looked for in the database of the pointer', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.remoteAccount('eu', 'us', 'bob');
		const album = await fixtures.album('eu', bob.id, 'holidays');

		// alice is stored in eu, the album in us
		assert.equal(await locations.eu.sets.album.find(alice.id, album.id) ?? null, null);
	});
});

describe('find entities which are not part of a cohort', () => {
	test('finds them in the local database only', async () => {
		const country = await fixtures.country('eu', 'Switzerland');

		assert.equal((await locations.eu.sets.country.find(country.id)).name, 'Switzerland');
		assert.equal(await locations.us.sets.country.find(country.id) ?? null, null);
	});
});

describe('views', () => {
	test('read the local database', async () => {
		await fixtures.account('eu', 'alice');
		await fixtures.account('eu', 'bob');
		await fixtures.remoteAccount('eu', 'us', 'carol');

		const directory = await locations.eu.views.accountDirectory.orderByAscending(entry => entry.username).toArray();

		assert.deepEqual(directory.map(entry => entry.username), ['alice', 'bob']);
		assert.equal(await locations.eu.views.accountDirectory.count(), 2);
		assert.equal(await locations.us.views.accountDirectory.count(), 1);
	});

	test('find, first and single by the columns of the view', async () => {
		const alice = await fixtures.account('eu', 'alice');
		await fixtures.account('eu', 'bob');

		assert.equal((await locations.eu.views.accountDirectory.find(alice.id)).username, 'alice');
		assert.equal((await locations.eu.views.accountDirectory.first((entry: any) => entry.username == 'bob')).username, 'bob');
		assert.equal((await locations.eu.views.accountDirectory.where((entry: any) => entry.username == 'alice').single()).id, alice.id);
	});

	test('only expose reading methods', () => {
		const view = locations.eu.views.accountDirectory as unknown as Record<string, unknown>;

		for (let method of ['find', 'toQuery', 'where', 'first', 'single', 'toArray', 'count', 'orderByAscending', 'limit']) {
			assert.equal(typeof view[method], 'function', method);
		}

		for (let method of ['firstAll', 'toArrayRemote', 'create', 'context']) {
			assert.equal(view[method], undefined, method);
		}
	});
});

describe('sets', () => {
	test('expose the methods of their kind of table', () => {
		const root = locations.eu.sets.account as unknown as Record<string, unknown>;
		const member = locations.eu.sets.album as unknown as Record<string, unknown>;
		const local = locations.eu.sets.country as unknown as Record<string, unknown>;

		for (let method of ['firstLocal', 'firstRemote', 'firstAll', 'singleLocal', 'singleRemote', 'singleAll', 'toArrayLocal', 'toArrayRemote', 'toArrayAll', 'countLocal', 'countRemote', 'countAll']) {
			assert.equal(typeof root[method], 'function', method);
			assert.equal(member[method], undefined, method);
			assert.equal(local[method], undefined, method);
		}

		for (let method of ['first', 'single', 'toArray', 'count']) {
			assert.equal(root[method], undefined, method);
			assert.equal(typeof member[method], 'function', method);
			assert.equal(typeof local[method], 'function', method);
		}
	});

	test('do not expose the context or the underlying vlquery set', () => {
		const set = locations.eu.sets.account as unknown as Record<string, unknown>;

		assert.ok(Object.isFrozen(set));
		assert.ok(Object.isFrozen(locations.eu.sets));
		assert.equal(set.context, undefined);
		assert.equal(set.modelConstructor, undefined);
	});
});

describe('stale pointers', () => {
	test('a pointer targeting a database the cohort left is followed and updated (eu → us → ap becomes eu → ap)', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		// us moves the cohort on, eu still targets us
		await locations.us.move(await locations.us.sets.account.find(account.id), 'ap');
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'us', us: 'ap', ap: 'ap' });

		const found = await locations.eu.sets.account.find(account.id);

		assert.equal(found.username, 'bob');
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), 'ap');
	});

	test('a path over multiple databases is followed to its end', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		await locations.us.move(await locations.us.sets.account.find(account.id), 'ap');
		await locations.ap.move(await locations.ap.sets.account.find(account.id), 'us');

		// eu → us → us: eu is up to date again
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'us', us: 'us', ap: 'us' });
		assert.equal((await locations.eu.sets.account.find(account.id)).username, 'bob');

		await locations.us.move(await locations.us.sets.account.find(account.id), 'eu');
		await locations.eu.move(await locations.eu.sets.account.find(account.id), 'ap');

		// ap moved to ap last, us still targets eu which targets ap
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'ap', us: 'eu', ap: 'ap' });
		assert.equal((await locations.us.sets.account.find(account.id)).username, 'bob');
		assert.equal(await inspector.pointer('us', 'account__pointer', account.id), 'ap');
	});

	test('a pointer of a deleted cohort is deleted once it is used', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		await locations.us.delete(await locations.us.sets.account.find(account.id));

		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), 'us');
		assert.equal(await locations.eu.sets.account.find(account.id), null);
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), undefined);
	});

	test('a pointer of a deleted cohort is kept while rows still reference it', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.remoteAccount('eu', 'us', 'bob');
		await fixtures.chat('eu', alice, bob, 'hello');

		await locations.us.delete(await locations.us.sets.account.find(bob.id));

		assert.equal(await locations.eu.sets.account.find(bob.id), null);
		assert.equal(await inspector.pointer('eu', 'account__pointer', bob.id), 'us');
	});

	test('a pointer of a cohort deleted after a move is deleted, following the path to the end', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		await locations.us.move(await locations.us.sets.account.find(account.id), 'ap');
		await locations.ap.delete(await locations.ap.sets.account.find(account.id));

		assert.equal(await locations.eu.sets.account.find(account.id), null);
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), undefined);
	});

	test('pointers running in a circle are detected', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		// corrupted by hand: us targets eu, which targets us
		await inspector.query('us', `UPDATE account__pointer SET target = 'eu' WHERE id = $1`, [account.id]);

		await assert.rejects(locations.eu.sets.account.find(account.id), /runs in a circle \(eu → us → eu\)/);
	});

	test('a pointer targeting a database which is not configured is rejected', async () => {
		const account = await fixtures.account('eu', 'alice');

		await inspector.query('eu', `UPDATE account__pointer SET target = 'mars' WHERE id = $1`, [account.id]);

		await assert.rejects(locations.eu.sets.account.find(account.id), /No database with tag 'mars' configured/);
	});
});
