import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Entity, QueryProxy } from '@acryps/local';
import { Account, Album, Chat, Country, DbContext, Message } from './managed/plain';
import { useLocations } from './harness';
import { Fixtures } from './fixtures';

const { locations, inspector } = useLocations(DbContext, 'plain');
const fixtures = new Fixtures(locations);

describe('create top level entities', () => {
	test('creates the pointer first and the entity with the id of the pointer, in the local database only', async () => {
		const account = await fixtures.account('eu', 'alice');

		assert.match(account.id, /^[0-9a-f-]{36}$/);
		assert.deepEqual(await inspector.pointers('account__pointer', account.id), { eu: 'eu' });
		assert.deepEqual(await inspector.storedIn('account', account.id), ['eu']);
	});

	test('stores the values of the entity', async () => {
		const account = await fixtures.account('us', 'bob', { bio: 'hello', score: 7, settings: { theme: 'dark' } });

		const [row] = await inspector.query('us', 'SELECT * FROM account WHERE id = $1', [account.id]);

		assert.equal(row.username, 'bob');
		assert.equal(row.bio, 'hello');
		assert.equal(row.score, 7);
		assert.deepEqual(row.settings, { theme: 'dark' });
	});

	test('each location creates in its own database', async () => {
		const eu = await fixtures.account('eu', 'eu');
		const us = await fixtures.account('us', 'us');
		const ap = await fixtures.account('ap', 'ap');

		assert.deepEqual(await inspector.pointers('account__pointer', eu.id), { eu: 'eu' });
		assert.deepEqual(await inspector.pointers('account__pointer', us.id), { us: 'us' });
		assert.deepEqual(await inspector.pointers('account__pointer', ap.id), { ap: 'ap' });
	});

	test('the created entity can be found right away', async () => {
		const account = await fixtures.account('eu', 'alice');
		const found = await locations.eu.sets.account.find(account.id);

		assert.equal(found.username, 'alice');
	});

	test('an id set on the entity is replaced by the id of the pointer', async () => {
		const account = new Account();
		account.id = '00000000-0000-0000-0000-000000000001';
		account.username = 'preset';
		account.created = new Date();

		await locations.eu.create(account);

		assert.notEqual(account.id, '00000000-0000-0000-0000-000000000001');
		assert.deepEqual(await inspector.storedIn('account', account.id), ['eu']);
	});

	test('referencing a cohort of another database gives that database a pointer to the new entity', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.remoteAccount('eu', 'us', 'bob');

		const chat = await fixtures.chat('eu', alice, bob, 'hello');

		assert.deepEqual(await inspector.storedIn('chat', chat.id), ['eu']);
		assert.deepEqual(await inspector.pointers('chat__pointer', chat.id), { eu: 'eu', us: 'eu' });
	});

	test('referencing cohorts of two other databases gives both a pointer', async () => {
		const bob = await fixtures.remoteAccount('eu', 'us', 'bob');
		const carol = await fixtures.remoteAccount('eu', 'ap', 'carol');

		const chat = await fixtures.chat('eu', bob, carol, 'hello');

		assert.deepEqual(await inspector.pointers('chat__pointer', chat.id), { eu: 'eu', us: 'eu', ap: 'eu' });
	});

	test('referencing only local cohorts creates no pointers elsewhere', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');

		const chat = await fixtures.chat('eu', alice, bob, 'hello');

		assert.deepEqual(await inspector.pointers('chat__pointer', chat.id), { eu: 'eu' });
	});

	test('a reference into its own cohort table through the pointer informs the database storing the referenced entity', async () => {
		const inviter = await fixtures.remoteAccount('eu', 'ap', 'inviter');
		const invitee = await fixtures.account('eu', 'invitee', { invitedById: inviter.id });

		assert.deepEqual(await inspector.pointers('account__pointer', invitee.id), { eu: 'eu', ap: 'eu' });
	});

	test('a reference to a deleted cohort creates the entity, no database is informed', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.remoteAccount('eu', 'us', 'bob');

		// bob is deleted in us, eu still has its pointer to us
		await locations.us.delete(await locations.us.sets.account.find(bob.id));

		const chat = await fixtures.chat('eu', alice, bob, 'hello');

		assert.deepEqual(await inspector.pointers('chat__pointer', chat.id), { eu: 'eu' });

		// the pointer to bob is still referenced by the chat, so it is kept
		assert.equal(await inspector.pointer('eu', 'account__pointer', bob.id), 'us');
	});

	test('top level entities can not be created with a pointer id', async () => {
		const account = new Account();
		account.username = 'alice';
		account.created = new Date();

		await assert.rejects((locations.eu.create as Function)('00000000-0000-0000-0000-000000000001', account), /'Account' is a top level entity and can only be created in database 'eu'/);
		assert.equal(await inspector.count('eu', 'account'), 0);
	});

	test('a missing pointer referenced by the entity fails the insert', async () => {
		const alice = await fixtures.account('eu', 'alice');

		const chat = new Chat();
		chat.fromAccountId = alice.id;
		chat.toAccountId = '00000000-0000-0000-0000-000000000001';
		chat.title = 'unknown';
		chat.created = new Date();

		await assert.rejects(locations.eu.create(chat), /foreign key/);
	});
});

describe('create cohort members', () => {
	test('creates the member in the local database storing its cohort', async () => {
		const account = await fixtures.account('eu', 'alice');
		const album = await fixtures.album('eu', account.id, 'holidays');

		assert.deepEqual(await inspector.storedIn('album', album.id), ['eu']);
	});

	test('creates the member in the remote database the pointer targets', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		const album = await fixtures.album('eu', account.id, 'holidays');

		assert.deepEqual(await inspector.storedIn('album', album.id), ['us']);
	});

	test('creates members below members in the database of the cohort', async () => {
		const account = await fixtures.remoteAccount('eu', 'ap', 'carol');
		const album = await fixtures.album('eu', account.id, 'holidays');
		const photo = await fixtures.photo('eu', account.id, album.id, 'beach');

		assert.deepEqual(await inspector.storedIn('photo', photo.id), ['ap']);
	});

	test('follows a stale pointer to the database the cohort moved to', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		// moved by us, eu still targets us
		await locations.us.move(await locations.us.sets.account.find(account.id), 'ap');

		const album = await fixtures.album('eu', account.id, 'holidays');

		assert.deepEqual(await inspector.storedIn('album', album.id), ['ap']);
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), 'ap');
	});

	test('requires the pointer id of the cohort', async () => {
		const album = new Album();
		album.name = 'holidays';

		await assert.rejects((locations.eu.create as Function)(album), /'Album' is part of the cohort of 'Account', the pointer id is required to create it/);
	});

	test('rejects an unknown pointer id', async () => {
		const album = new Album();
		album.name = 'holidays';
		album.accountId = '00000000-0000-0000-0000-000000000001';

		await assert.rejects(locations.eu.create('00000000-0000-0000-0000-000000000001', album), /No pointer '00000000-0000-0000-0000-000000000001' found for 'Account' in database 'eu'/);
	});

	test('rejects a pointer id the local database does not know, even if another database stores the cohort', async () => {
		const account = await fixtures.account('us', 'bob');

		const album = new Album();
		album.name = 'holidays';
		album.accountId = account.id;
		album.visibility = 'public' as any;

		await assert.rejects(locations.eu.create(account.id, album), /No pointer/);
	});

	test('a pointer referenced by the member is not copied, the insert fails if the target database does not know it', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.account('eu', 'bob');
		const chat = await fixtures.chat('eu', alice, bob, 'hello');

		await locations.eu.move(chat, 'us');

		// us knows alice and bob through the chat, but not carol, who has never been in contact with us
		const carol = await fixtures.account('eu', 'carol');

		await assert.rejects(fixtures.message('eu', chat.id, carol, 'hi'), /foreign key/);

		// alice is known
		const message = await fixtures.message('eu', chat.id, alice, 'hi');
		assert.deepEqual(await inspector.storedIn('message', message.id), ['us']);
	});
});

describe('create entities which are not part of a cohort', () => {
	test('creates them in the local database', async () => {
		const country = await fixtures.country('us', 'Switzerland');

		assert.equal(typeof country.id, 'number');
		assert.equal(await inspector.count('us', 'country'), 1);
		assert.equal(await inspector.count('eu', 'country'), 0);
	});

	test('rejects a pointer id', async () => {
		const country = new Country();
		country.name = 'Switzerland';

		await assert.rejects((locations.eu.create as Function)('00000000-0000-0000-0000-000000000001', country), /'Country' is not part of a cohort and can only be created in database 'eu'/);
	});
});

describe('entities outside of the context', () => {
	class StrangerQueryProxy extends QueryProxy {}

	class Stranger extends Entity<StrangerQueryProxy> {
		name: string;

		$$meta = {
			source: 'stranger',
			columns: {
				id: { type: 'uuid', name: 'id' },
				name: { type: 'text', name: 'name' }
			},
			get set() {
				return null as any;
			}
		};
	}

	test('can not be created, updated, deleted, moved or duplicated', async () => {
		const stranger = new Stranger();
		stranger.id = '00000000-0000-0000-0000-000000000001';

		const message = /'Stranger' is not part of the context of database 'eu'/;

		await assert.rejects((locations.eu.create as Function)(stranger), message);
		await assert.rejects((locations.eu.update as Function)(stranger), message);
		await assert.rejects((locations.eu.delete as Function)(stranger), message);
		await assert.rejects((locations.eu.move as Function)(stranger, 'us'), message);
		assert.throws(() => (locations.eu.createDuplicate as Function)(stranger), message);
	});
});

describe('create duplicates', () => {
	test('copies the stored values without the id', async () => {
		const account = await fixtures.account('eu', 'alice', { bio: 'bio', score: 3 });
		const duplicate = locations.eu.createDuplicate(account);

		assert.equal(duplicate.id, undefined);
		assert.equal(duplicate.username, 'alice');
		assert.equal(duplicate.bio, 'bio');
		assert.equal(duplicate.score, 3);
		assert.ok(duplicate instanceof Account);

		await locations.eu.create(duplicate);

		assert.notEqual(duplicate.id, account.id);
		assert.equal(await inspector.count('eu', 'account'), 2);
	});

	test('duplicates cohort members, which can be created in the cohort', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		const chatPartner = await fixtures.account('eu', 'alice');
		const chat = await fixtures.chat('eu', account, chatPartner, 'chat');
		const message = await fixtures.message('eu', chat.id, account, 'hi');

		const duplicate: Message = locations.eu.createDuplicate(message);
		await locations.eu.create(chat.id, duplicate);

		assert.equal(await inspector.count('eu', 'message'), 2);
	});
});
