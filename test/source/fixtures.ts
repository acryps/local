import { Database } from '@acryps/local';
import { Account, Album, Chat, Country, DbContext, Message, Photo, Reaction, Visibility } from './managed/plain';
import { Inspector, Tag } from './harness';

/**
 * Builders of the entities of the plain schema, created through the library
 */
export class Fixtures {
	constructor(private readonly databases: Record<Tag, Database<DbContext>>) {}

	/**
	 * Creates the account in the database of the location, top level entities are always created locally
	 */
	account(location: Tag, username: string, values: Partial<Account> = {}) {
		const account = new Account();
		account.username = username;
		account.created = values.created ?? new Date('2026-01-01T00:00:00Z');

		Object.assign(account, values);

		return this.databases[location].create(account);
	}

	album(location: Tag, accountId: string, name: string, visibility = Visibility.public) {
		const album = new Album();
		album.accountId = accountId;
		album.name = name;
		album.visibility = visibility as Visibility;

		return this.databases[location].create(accountId, album);
	}

	photo(location: Tag, accountId: string, albumId: string, caption: string, values: Partial<Photo> = {}) {
		const photo = new Photo();
		photo.albumId = albumId;
		photo.caption = caption;

		Object.assign(photo, values);

		return this.databases[location].create(accountId, photo);
	}

	chat(location: Tag, from: Account, to: Account, title: string, created = new Date('2026-01-01T00:00:00Z')) {
		const chat = new Chat();
		chat.fromAccountId = from.id;
		chat.toAccountId = to.id;
		chat.title = title;
		chat.created = created;

		return this.databases[location].create(chat);
	}

	message(location: Tag, chatId: string, sender: Account, content: string, sent = new Date('2026-01-01T00:00:00Z')) {
		const message = new Message();
		message.chatId = chatId;
		message.senderId = sender.id;
		message.content = content;
		message.sent = sent;

		return this.databases[location].create(chatId, message);
	}

	reaction(location: Tag, chatId: string, messageId: string, account: Account, emoji: string) {
		const reaction = new Reaction();
		reaction.messageId = messageId;
		reaction.accountId = account.id;
		reaction.emoji = emoji;

		return this.databases[location].create(chatId, reaction);
	}

	country(location: Tag, name: string) {
		const country = new Country();
		country.name = name;

		return this.databases[location].create(country);
	}

	/**
	 * Creates the account in the first location and moves it to the second, the first location keeps a pointer to it
	 *
	 * top level entities can only be created in the local database, this is how a location learns about cohorts stored elsewhere
	 */
	async remoteAccount(knownBy: Tag, storedIn: Tag, username: string, values: Partial<Account> = {}) {
		const account = await this.account(knownBy, username, values);
		await this.databases[knownBy].move(account, storedIn);

		return account;
	}
}

/**
 * Inserts a cohort directly into a database, without the library, so its stored values can be chosen exactly
 */
export const insertAccountRow = async (inspector: Inspector, tag: Tag, id: string, columns: Record<string, string>) => {
	await inspector.query(tag, `INSERT INTO account__pointer (id, target) VALUES ($1, $2)`, [id, tag]);

	const names = Object.keys(columns);

	await inspector.query(tag, `INSERT INTO account (id, ${names.map(name => `"${name}"`).join(', ')}) VALUES ($1, ${names.map(name => columns[name]).join(', ')})`, [id]);
};

export const sortedIds = (items: { id: string }[]) => items.map(item => item.id).sort();
export const names = (items: { username?: string, name?: string, title?: string, content?: string }[]) => items.map(item => item.username ?? item.name ?? item.title ?? item.content);
