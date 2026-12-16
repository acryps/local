import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Album, DbContext, Message } from './managed/plain';
import { useLocations } from './harness';
import { Fixtures, names } from './fixtures';

const { locations, inspector } = useLocations(DbContext, 'plain');
const fixtures = new Fixtures(locations);

/**
 * - alice stored in eu, bob in us and carol in ap, eu knows all of them
 * - the chat between alice and carol, created in eu and moved to us, with messages from both
 * - the chat between alice and bob, stored in eu
 */
const seed = async () => {
	const alice = await fixtures.account('eu', 'alice');
	const bob = await fixtures.remoteAccount('eu', 'us', 'bob');
	const carol = await fixtures.remoteAccount('eu', 'ap', 'carol');

	const movedChat = await fixtures.chat('eu', alice, carol, 'moved', new Date('2026-01-02T00:00:00Z'));
	await fixtures.message('eu', movedChat.id, alice, 'first', new Date('2026-01-02T10:00:00Z'));
	await fixtures.message('eu', movedChat.id, carol, 'second', new Date('2026-01-02T11:00:00Z'));
	await fixtures.message('eu', movedChat.id, alice, 'third', new Date('2026-01-02T12:00:00Z'));
	await locations.eu.move(movedChat, 'us');

	const localChat = await fixtures.chat('eu', alice, bob, 'local', new Date('2026-01-01T00:00:00Z'));
	const greeting = await fixtures.message('eu', localChat.id, bob, 'hello');
	await fixtures.reaction('eu', localChat.id, greeting.id, alice, '👋');

	const albums = await fixtures.album('eu', bob.id, 'bob album');
	await fixtures.photo('eu', bob.id, albums.id, 'bob photo', { taggedId: carol.id });

	return { alice, bob, carol, movedChat, localChat, greeting };
};

describe('fetch', () => {
	test('a reference to a pointer loads the entity from the database the pointer targets', async () => {
		const { localChat } = await seed();
		const chat = await locations.eu.sets.chat.find(localChat.id);

		const from = await locations.eu.fetch(chat.fromAccount);
		const to = await locations.eu.fetch(chat.toAccount);

		assert.equal(from.username, 'alice');
		assert.equal(to.username, 'bob');
	});

	test('the pointer is looked up in the database storing the item, not the local database', async () => {
		const { movedChat, carol } = await seed();

		// eu forgets carol, us (storing the chat) got the pointer to carol along with the chat
		await inspector.query('eu', 'DELETE FROM account__pointer WHERE id = $1', [carol.id]);

		const chat = await locations.eu.sets.chat.find(movedChat.id);
		const to = await locations.eu.fetch(chat.toAccount);

		assert.equal(to.username, 'carol');
	});

	test('a reference within a cohort loads from the database storing the cohort', async () => {
		const { movedChat } = await seed();

		const chat = await locations.eu.sets.chat.find(movedChat.id);
		const [message] = await locations.eu.related(chat.messages).orderByAscending(message => message.sent).toArray();

		const fetched = await locations.eu.fetch(message.chat);

		assert.equal(fetched.title, 'moved');
	});

	test('a reference to the top level entity of a member found by its pointer', async () => {
		const { bob } = await seed();

		const [album] = await locations.us.sets.album.toArray();
		const found = await locations.eu.sets.album.find(bob.id, album.id);

		assert.equal((await locations.eu.fetch(found.account)).username, 'bob');
	});

	test('a reference to a table which is not part of a cohort loads from the local database', async () => {
		await fixtures.country('eu', 'Switzerland');
		await fixtures.country('us', 'Canada');

		// both countries have the id 1, the account stored in us references 1 in us
		const account = await fixtures.remoteAccount('eu', 'us', 'bob', { countryId: 1 });

		const found = await locations.eu.sets.account.find(account.id);

		assert.equal((await locations.eu.fetch(found.country)).name, 'Switzerland');
		assert.equal((await locations.us.fetch(found.country)).name, 'Canada');
	});

	test('an empty reference returns null', async () => {
		const account = await fixtures.account('eu', 'alice');

		assert.equal(await locations.eu.fetch(account.invitedBy), null);
		assert.equal(await locations.eu.fetch(account.country), null);
	});

	test('a reference to a deleted cohort returns null', async () => {
		const { localChat, bob } = await seed();

		await inspector.query('us', 'DELETE FROM photo');
		await inspector.query('us', 'DELETE FROM album');
		await locations.us.delete(await locations.us.sets.account.find(bob.id));

		const chat = await locations.eu.sets.chat.find(localChat.id);

		assert.equal(await locations.eu.fetch(chat.toAccount), null);
	});

	test('a prefetched reference is returned without loading it again', async () => {
		await seed();

		const chat = await locations.eu.sets.chat.include(chat => chat.fromAccount).firstLocal();
		const included = await chat.fromAccount.fetch();

		assert.ok(included);
		assert.equal(await locations.eu.fetch(chat.fromAccount), included);
	});

	test('the reference of an item created by hand loads through the local database', async () => {
		const { bob } = await seed();

		const message = new Message();
		message.senderId = bob.id;

		assert.equal((await locations.eu.fetch(message.sender)).username, 'bob');
	});
});

describe('related', () => {
	test('entities of the cohort of the item are read from the database storing it', async () => {
		const { movedChat } = await seed();
		const chat = await locations.eu.sets.chat.find(movedChat.id);

		const messages = await locations.eu.related(chat.messages).orderByAscending(message => message.sent).toArray();

		assert.deepEqual(names(messages), ['first', 'second', 'third']);
	});

	test('supports the query methods of a single database', async () => {
		const { movedChat, alice } = await seed();
		const chat = await locations.eu.sets.chat.find(movedChat.id);
		const related = () => locations.eu.related(chat.messages);

		assert.equal(await related().count(), 3);
		assert.equal(await related().where(message => message.senderId == alice.id).count(), 2);
		assert.equal((await related().orderByDescending(message => message.sent).first()).content, 'third');
		assert.equal((await related().single((message: any) => message.content == 'second')).content, 'second');
		assert.deepEqual(names(await related().orderByAscending(message => message.sent).skip(1).limit(1).toArray()), ['second']);
		assert.deepEqual(names(await related().orderByAscending(message => message.sent).page(1, 2).toArray()), ['third']);
	});

	test('members below members are read from the database storing the cohort', async () => {
		const { bob } = await seed();

		const account = await locations.eu.sets.account.find(bob.id);
		const [album] = await locations.eu.related(account.albums).toArray();
		const photos = await locations.eu.related(album.photos).toArray();

		assert.equal(album.name, 'bob album');
		assert.deepEqual(names(photos.map(photo => ({ name: photo.caption }))), ['bob photo']);
	});

	test('entities referencing the pointer of the item are read from the local database', async () => {
		const { bob } = await seed();
		const account = await locations.eu.sets.account.find(bob.id);

		// the chat between alice and bob is stored in eu
		assert.deepEqual(names(await locations.eu.related(account.toChats).toArray()), ['local']);

		// us stores bob, but not the chat
		assert.deepEqual(await locations.us.related(account.toChats).toArray(), []);
	});

	test('entities referencing the pointer from within another cohort are read from the local database', async () => {
		const { bob, alice } = await seed();

		assert.deepEqual(names(await locations.eu.related(bob.sentMessages).toArray()), ['hello']);
		assert.equal(await locations.eu.related(alice.reactions).count(), 1);

		// alice's messages in the chat moved to us are not found in eu
		assert.equal(await locations.eu.related(alice.sentMessages).count(), 0);
		assert.equal(await locations.us.related(alice.sentMessages).count(), 2);
	});

	test('entities referencing a pointer from within the same table are read from the local database', async () => {
		const inviter = await fixtures.account('eu', 'inviter');
		await fixtures.account('eu', 'invitee', { invitedById: inviter.id });

		assert.deepEqual(names(await locations.eu.related(inviter.invitees).toArray()), ['invitee']);
	});

	test('entities of a table which is not part of a cohort are read from the local database', async () => {
		const switzerland = await fixtures.country('eu', 'Switzerland');
		await fixtures.account('eu', 'alice', { countryId: switzerland.id });

		assert.deepEqual(names(await locations.eu.related(switzerland.accounts).toArray()), ['alice']);
	});

	test('a top level item created by hand is located by its pointer', async () => {
		const { bob } = await seed();

		const account = new Account();
		account.id = bob.id;

		assert.equal(await locations.eu.related(account.albums).count(), 1);
	});

	test('a member created by hand can not be located', async () => {
		const { bob } = await seed();
		const [stored] = await locations.us.sets.album.toArray();

		const album = new Album();
		album.id = stored.id;
		album.accountId = bob.id;

		await assert.rejects(locations.eu.related(album.photos).toArray(), /'Album' '.*' has not been loaded through database 'eu', the pointer id of its cohort is required/);
	});
});

describe('includes', () => {
	test('include loads references to pointers from the database the pointer targets', async () => {
		await seed();

		const chats = await locations.eu.sets.chat.include(chat => chat.toAccount).orderByAscending(chat => chat.created).toArrayAll();

		assert.deepEqual(names(chats), ['local', 'moved']);
		assert.equal((await chats[0].toAccount.fetch()).username, 'bob');
		assert.equal((await chats[1].toAccount.fetch()).username, 'carol');
	});

	test('includeTree loads nested references across cohorts and databases', async () => {
		await seed();

		const chats = await locations.eu.sets.chat.includeTree({
			title: true,
			created: true,
			fromAccount: { username: true },
			messages: {
				content: true,
				sent: true,
				sender: {
					username: true,
					albums: {
						name: true,
						photos: { caption: true }
					}
				},
				reactions: { emoji: true }
			}
		}).orderByAscending(chat => chat.created).toArrayAll();

		const [local, moved] = chats;

		assert.equal((await local.fromAccount.fetch()).username, 'alice');

		const [greeting] = await local.messages.toArray();
		const sender = await greeting.sender.fetch();
		const [album] = await sender.albums.toArray();
		const [photo] = await album.photos.toArray();

		assert.equal(greeting.content, 'hello');
		assert.equal(sender.username, 'bob');
		assert.equal(album.name, 'bob album');
		assert.equal(photo.caption, 'bob photo');
		assert.equal((await greeting.reactions.toArray())[0].emoji, '👋');

		const messages = await moved.messages.toArray();
		const senders = await Promise.all(messages.map(message => message.sender.fetch()));

		assert.deepEqual(senders.map(sender => sender.username).sort(), ['alice', 'alice', 'carol']);
	});

	test('includeTree loads entities referencing the pointer of the item from the local database', async () => {
		const { bob } = await seed();

		const account = await locations.eu.sets.account.includeTree({
			username: true,
			toChats: { title: true },
			sentMessages: { content: true }
		}).singleRemote((account: any) => account.username == 'bob');

		assert.equal(account.id, bob.id);
		assert.deepEqual(names(await account.toChats.toArray()), ['local']);
		assert.deepEqual(names(await account.sentMessages.toArray()), ['hello']);
	});

	test('includes of a cohort member query', async () => {
		await seed();

		const [message] = await locations.eu.sets.message.include(message => message.sender).toArray();

		assert.equal((await message.sender.fetch()).username, 'bob');
	});

	test('an empty reference to a pointer is included as null', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const album = await fixtures.album('eu', alice.id, 'album');
		await fixtures.photo('eu', alice.id, album.id, 'untagged');

		const [photo] = await locations.eu.sets.photo.includeTree({ caption: true, tagged: { username: true } }).toArray();

		assert.equal(await photo.tagged.fetch(), null);
	});

	test('the entities loaded through includes remember the database they are stored in', async () => {
		await seed();

		const chat = await locations.eu.sets.chat.includeTree({ messages: { id: true, content: true, sent: true, chatId: true, senderId: true, sender: { albums: { id: true, name: true, visibility: true, accountId: true } } } }).firstLocal();
		const [message] = await chat.messages.toArray();
		const sender = await message.sender.fetch();
		const [album] = await sender.albums.toArray();

		// the album is stored in us, along with bob
		album.name = 'renamed';
		await locations.eu.update(album);

		assert.equal((await inspector.query('us', 'SELECT name FROM album'))[0].name, 'renamed');

		// the message is stored in eu
		message.content = 'edited';
		await locations.eu.update(message);

		assert.equal((await inspector.query('eu', 'SELECT content FROM message'))[0].content, 'edited');
	});
});

describe('backload', () => {
	test('loads the missing references of a loaded item', async () => {
		const { movedChat } = await seed();
		const chat = await locations.eu.sets.chat.find(movedChat.id);

		await locations.eu.backload(chat, { messages: { content: true }, toAccount: { username: true }, fromAccount: { username: true } });

		assert.equal((await chat.messages.toArray()).length, 3);
		assert.equal((await chat.toAccount.fetch()).username, 'carol');
		assert.equal((await chat.fromAccount.fetch()).username, 'alice');
	});

	test('loads the references of a top level item created by hand, located by its pointer', async () => {
		const { bob } = await seed();

		const account = new Account();
		account.id = bob.id;

		await locations.eu.backload(account, { albums: { name: true } });

		assert.deepEqual(names(await account.albums.toArray()), ['bob album']);
	});

	test('loads the references of a member created by hand with the pointer id of its cohort', async () => {
		const { movedChat } = await seed();
		const [stored] = await locations.us.sets.message.where((message: any) => message.content == 'first').toArray();

		const message = new Message();
		message.id = stored.id;
		message.chatId = movedChat.id;
		message.senderId = stored.senderId;

		await locations.eu.backload(message, { chat: { title: true }, sender: { username: true } }, movedChat.id);

		assert.equal((await message.chat.fetch()).title, 'moved');
		assert.equal((await message.sender.fetch()).username, 'alice');
	});

	test('a member created by hand requires the pointer id of its cohort', async () => {
		const { movedChat } = await seed();

		const message = new Message();
		message.id = '00000000-0000-0000-0000-000000000001';
		message.chatId = movedChat.id;

		await assert.rejects(locations.eu.backload(message, { chat: { title: true } }), /has not been loaded through database 'eu', the pointer id of its cohort is required/);
	});

	test('already loaded references are kept', async () => {
		const { localChat } = await seed();

		const chat = await locations.eu.sets.chat.include(chat => chat.fromAccount).firstLocal(chat => chat.id == localChat.id);
		const included = await chat.fromAccount.fetch();

		await locations.eu.backload(chat, { fromAccount: { username: true }, toAccount: { username: true } });

		assert.equal(await chat.fromAccount.fetch(), included);
		assert.equal((await chat.toAccount.fetch()).username, 'bob');
	});
});
