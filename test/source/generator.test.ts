import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Account, Album, Chat, DbContext, Message, Photo, Reaction } from './managed/plain';
import { host, Inspector, ports } from './harness';

const cli = resolve(__dirname, '..', '..', '.built', 'cli.js');
const inspector = new Inspector('generator');
const directories: string[] = [];

after(async () => {
	await inspector.close();

	for (let directory of directories) {
		rmSync(directory, { recursive: true, force: true });
	}
});

beforeEach(() => inspector.execute('eu', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'));

const run = (directory: string, command: string) => {
	// the connection is configured in the vlconfig.json, the PG variables of the test run must not interfere
	const environment = Object.assign({}, process.env);

	for (let key of Object.keys(environment).filter(key => key.startsWith('PG'))) {
		delete environment[key];
	}

	return spawnSync(process.execPath, [cli, command], { cwd: directory, encoding: 'utf8', env: environment });
};

/**
 * Applies the schema to the generator database and runs `acryps-local create-context` against it
 *
 * @param context options of the context section of the vlconfig.json, besides the connection and the outFile
 */
const generate = async (schema: string, context: Record<string, unknown> = {}) => {
	await inspector.execute('eu', schema);

	const directory = mkdtempSync(join(tmpdir(), 'acryps-local-generator-'));
	directories.push(directory);

	writeFileSync(join(directory, 'vlconfig.json'), JSON.stringify({
		context: Object.assign({
			outFile: 'managed/context.ts',
			connection: { host, port: ports.eu, database: 'generator', user: 'local', password: 'local' }
		}, context)
	}));

	const result = run(directory, 'create-context');
	const outFile = join(directory, 'managed', 'context.ts');

	return {
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
		source: existsSync(outFile) ? readFileSync(outFile, 'utf8') : undefined
	};
};

/**
 * Expects the generation to fail without writing a context, with every problem listed
 */
const rejects = async (schema: string, ...problems: (string | RegExp)[]) => {
	const result = await generate(schema);

	assert.equal(result.status, 1, result.stdout);
	assert.equal(result.source, undefined);

	for (let problem of problems) {
		if (typeof problem == 'string') {
			assert.ok(result.stderr.includes(problem), `expected '${problem}' in:\n${result.stderr}`);
		} else {
			assert.match(result.stderr, problem);
		}
	}

	return result;
};

const accountCohort = `
	CREATE TABLE account__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT NOT NULL);
	CREATE TABLE account (id UUID PRIMARY KEY REFERENCES account__pointer (id), username TEXT);
`;

const chatCohort = `
	CREATE TABLE chat__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT NOT NULL);
	CREATE TABLE chat (id UUID PRIMARY KEY REFERENCES chat__pointer (id), from_account_id UUID CONSTRAINT from_account__from_chats REFERENCES account__pointer (id));
`;

describe('create-context', () => {
	test('writes the context of a valid schema', async () => {
		const result = await generate(`
			${accountCohort}
			${chatCohort}
			CREATE TABLE message (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), chat_id UUID CONSTRAINT chat__messages REFERENCES chat (id), content TEXT);
			CREATE TABLE country (id SERIAL PRIMARY KEY, name TEXT);
		`);

		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /created context '.*context\.ts'/);

		const source = result.source;

		assert.match(source, /from '@acryps\/local'/);
		assert.match(source, /account = new RootSet<Account, AccountQueryProxy>\(Account, this\)/);
		assert.match(source, /chat = new RootSet<Chat, ChatQueryProxy>\(Chat, this\)/);
		assert.match(source, /message = new MemberSet<Message, MessageQueryProxy>\(Message, this\)/);
		assert.match(source, /country = new DbSet<Country, CountryQueryProxy>\(Country, this\)/);
		assert.match(source, /static readonly \$\$cohorts: CohortStructure/);
		assert.match(source, /pointer: "account__pointer"/);
	});

	test('leaves out the pointer tables, references to pointers reference the table the pointer points to', async () => {
		const { source } = await generate(`${accountCohort} ${chatCohort}`);

		assert.doesNotMatch(source, /class AccountPointer/);
		assert.doesNotMatch(source, /accountPointer =/);
		assert.match(source, /\$fromAccount = new ForeignReference<Account>\(this, "fromAccountId", Account\)/);
		assert.match(source, /fromChats = new PrimaryReference<Chat, ChatQueryProxy>\(this, "fromAccountId", Chat\)/);
	});

	test('references to pointers can not be used in queries, their columns can', async () => {
		const { source } = await generate(`${accountCohort} ${chatCohort}`);
		const proxy = source.substring(source.indexOf('class ChatQueryProxy'), source.indexOf('class Chat '));

		assert.doesNotMatch(proxy, /get fromAccount\(\)/);
		assert.match(proxy, /get fromAccountId\(\)/);
	});

	test('accepts a schema without cohorts', async () => {
		const result = await generate(`CREATE TABLE country (id SERIAL PRIMARY KEY, name TEXT);`);

		assert.equal(result.status, 0, result.stderr);
		assert.match(result.source, /country = new DbSet<Country, CountryQueryProxy>/);
		assert.match(result.source, /cohorts: \[\s*\]/);
	});

	test('accepts members referencing each other in a circle', async () => {
		const result = await generate(`
			${accountCohort}
			CREATE TABLE album (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), account_id UUID CONSTRAINT account__albums REFERENCES account (id));
			CREATE TABLE photo (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), album_id UUID CONSTRAINT album__photos REFERENCES album (id));
			ALTER TABLE album ADD COLUMN cover_id UUID CONSTRAINT cover__covered_albums REFERENCES photo (id);
		`);

		assert.equal(result.status, 0, result.stderr);
		assert.match(result.source, /photo = new MemberSet/);
	});

	test('writes enums, views and the run context', async () => {
		const result = await generate(`
			CREATE TYPE mood AS ENUM ('happy', 'sad');
			${accountCohort}
			ALTER TABLE account ADD COLUMN mood mood;
			CREATE VIEW account_name AS SELECT id, username FROM account;
		`, { runContext: true });

		assert.equal(result.status, 0, result.stderr);
		assert.match(result.source, /export class Mood extends QueryEnum/);
		assert.match(result.source, /accountName: new ViewSet<AccountNameView, AccountNameViewProxy>/);
		assert.match(result.source, /constructor\(client: DbClient, runContext: RunContext\)/);
	});

	test('foreign keys to pointers not named after the references are part of the structure, but not exposed as references', async () => {
		const result = await generate(`
			${accountCohort}
			CREATE TABLE chat__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT NOT NULL);
			CREATE TABLE chat (id UUID PRIMARY KEY REFERENCES chat__pointer (id), account_id UUID CONSTRAINT unconventional REFERENCES account__pointer (id));
		`);

		assert.equal(result.status, 0, result.stderr);
		assert.doesNotMatch(result.source, /ForeignReference<Account>/);
		assert.match(result.source, /\{ type: Chat, column: "accountId", root: Account \}/);
	});
});

describe('create-context validation', () => {
	test('a pointer table points to an existing table', async () => {
		await rejects(`CREATE TABLE ghost__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT);`,
			`Pointer table 'ghost__pointer' does not point to a table, no table 'ghost' found`);
	});

	test('the id of a pointer table has a default', async () => {
		await rejects(`
			CREATE TABLE account__pointer (id UUID PRIMARY KEY, target TEXT);
			CREATE TABLE account (id UUID PRIMARY KEY REFERENCES account__pointer (id));
		`, `Pointer table 'account__pointer' has no default for its id`);
	});

	test('a pointer table has an id', async () => {
		await rejects(`
			CREATE TABLE account__pointer (key UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT);
			CREATE TABLE account (id UUID PRIMARY KEY REFERENCES account__pointer (key));
		`, `Pointer table 'account__pointer' has no column 'id'`, `Pointer table 'account__pointer' has a column 'key', pointer tables only consist of 'id' and 'target'`);
	});

	test('a pointer table has a target of type text', async () => {
		await rejects(`
			CREATE TABLE account__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
			CREATE TABLE account (id UUID PRIMARY KEY REFERENCES account__pointer (id));
			CREATE TABLE chat__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target VARCHAR(10));
			CREATE TABLE chat (id UUID PRIMARY KEY REFERENCES chat__pointer (id));
		`, `Pointer table 'account__pointer' has no column 'target'`, `Pointer table 'chat__pointer' has a column 'target' of type 'varchar', the tag of a database is stored as 'text'`);
	});

	test('a pointer table only consists of id and target', async () => {
		await rejects(`
			CREATE TABLE account__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT, created TIMESTAMP);
			CREATE TABLE account (id UUID PRIMARY KEY REFERENCES account__pointer (id));
		`, `Pointer table 'account__pointer' has a column 'created', pointer tables only consist of 'id' and 'target'`);
	});

	test('a pointer table references no other tables', async () => {
		await rejects(`
			CREATE TABLE location (tag TEXT PRIMARY KEY);
			CREATE TABLE account__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT REFERENCES location (tag));
			CREATE TABLE account (id UUID PRIMARY KEY REFERENCES account__pointer (id));
		`, `Pointer table 'account__pointer' references 'location' (column 'target'), pointer tables are stored in every database and can not reference other tables`);
	});

	test('the id of a pointer table has the type of the id of the table it points to', async () => {
		await rejects(`
			CREATE TABLE account__pointer (id BIGINT PRIMARY KEY DEFAULT 1, target TEXT);
			CREATE TABLE account (id INTEGER PRIMARY KEY REFERENCES account__pointer (id));
		`, `Pointer table 'account__pointer' has an id of type 'int8', but 'account' has an id of type 'int4'`);
	});

	test('the id of the table references its pointer', async () => {
		await rejects(`
			CREATE TABLE account__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT);
			CREATE TABLE account (id UUID PRIMARY KEY);
		`, `Table 'account' has a pointer table, but its id does not reference 'account__pointer' (id). Add 'REFERENCES account__pointer (id)' to its id`);
	});

	test('tables of a cohort have uuid ids', async () => {
		await rejects(`
			${accountCohort}
			CREATE TABLE album (id SERIAL PRIMARY KEY, account_id UUID REFERENCES account (id));
		`, `Table 'album' belongs to the cohort of 'account' but has an id of type 'int4', cohort tables require ids of type 'uuid' to be unique across all databases`);
	});

	test('the top level table of a cohort has a uuid id', async () => {
		await rejects(`
			CREATE TABLE account__pointer (id SERIAL PRIMARY KEY, target TEXT);
			CREATE TABLE account (id INTEGER PRIMARY KEY REFERENCES account__pointer (id));
		`, `Table 'account' belongs to the cohort of 'account' but has an id of type 'int4'`);
	});

	test('a table belongs to one cohort at most', async () => {
		await rejects(`
			${accountCohort}
			${chatCohort}
			CREATE TABLE attachment (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), account_id UUID REFERENCES account (id), chat_id UUID REFERENCES chat (id));
		`, /Table 'attachment' belongs to multiple cohorts \('(account|chat)', '(account|chat)'\), its rows can only be stored in one database. Reference all but one of them through their pointer tables/);
	});

	test('a table belongs to one cohort at most, through other tables', async () => {
		await rejects(`
			${accountCohort}
			${chatCohort}
			CREATE TABLE album (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), account_id UUID REFERENCES account (id));
			CREATE TABLE message (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), chat_id UUID REFERENCES chat (id));
			CREATE TABLE attachment (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), album_id UUID REFERENCES album (id), message_id UUID REFERENCES message (id));
		`, /Table 'attachment' belongs to multiple cohorts/);
	});

	test('a top level table references other cohorts through their pointer tables', async () => {
		await rejects(`
			${accountCohort}
			CREATE TABLE album (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), account_id UUID REFERENCES account (id));
			CREATE TABLE chat__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT);
			CREATE TABLE chat (id UUID PRIMARY KEY REFERENCES chat__pointer (id), account_id UUID REFERENCES account (id), album_id UUID REFERENCES album (id));
		`,
			`Top level table 'chat' references 'account' of the cohort of 'account' directly (column 'account_id'), its rows can be stored in another database. Reference 'account' through its pointer table instead`,
			`Top level table 'chat' references 'album' of the cohort of 'account' directly (column 'album_id')`);
	});

	test('every problem is listed at once', async () => {
		const result = await rejects(`
			CREATE TABLE ghost__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT);
			${accountCohort}
			CREATE TABLE album (id SERIAL PRIMARY KEY, account_id UUID REFERENCES account (id));
			CREATE TABLE photo (id SERIAL PRIMARY KEY, album_id INTEGER REFERENCES album (id));
		`, 'Invalid cohort structure:', `'ghost__pointer'`, `Table 'album'`, `Table 'photo'`);

		assert.equal(result.stderr.split('\n').filter(line => line.startsWith('- ')).length, 3);
	});

	test('an existing context is not overwritten by an invalid schema', async () => {
		const valid = await generate(accountCohort);
		assert.equal(valid.status, 0);

		await inspector.execute('eu', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;');

		const directory = mkdtempSync(join(tmpdir(), 'acryps-local-generator-'));
		directories.push(directory);

		mkdirSync(join(directory, 'managed'));
		writeFileSync(join(directory, 'managed', 'context.ts'), valid.source);
		writeFileSync(join(directory, 'vlconfig.json'), JSON.stringify({ context: { outFile: 'managed/context.ts', connection: { host, port: ports.eu, database: 'generator', user: 'local', password: 'local' } } }));

		await inspector.execute('eu', `CREATE TABLE ghost__pointer (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target TEXT);`);

		const result = run(directory, 'create-context');

		assert.equal(result.status, 1);
		assert.equal(readFileSync(join(directory, 'managed', 'context.ts'), 'utf8'), valid.source);
	});
});

describe('create-context errors', () => {
	test('unsupported column types', async () => {
		const result = await generate(`CREATE TABLE product (id SERIAL PRIMARY KEY, price NUMERIC);`);

		assert.equal(result.status, 1);
		assert.match(result.stderr, /Unsupported column type 'numeric' in column 'price' of 'product'/);
		assert.equal(result.source, undefined);
	});

	test('tables colliding with members of the database context', async () => {
		const result = await generate(`CREATE TABLE "fetch" (id SERIAL PRIMARY KEY);`);

		assert.equal(result.status, 1);
		assert.match(result.stderr, /Table or view 'fetch' collides with the DatabaseContext member 'fetch'/);
	});

	test('a missing vlconfig.json', () => {
		const directory = mkdtempSync(join(tmpdir(), 'acryps-local-generator-'));
		directories.push(directory);

		const result = run(directory, 'create-context');

		assert.equal(result.status, 1);
		assert.match(result.stderr, /No vlconfig.json configuration found/);
	});

	test('an unknown command', () => {
		const directory = mkdtempSync(join(tmpdir(), 'acryps-local-generator-'));
		directories.push(directory);

		const result = run(directory, 'nope');

		assert.equal(result.status, 1);
		assert.match(result.stderr, /invalid command: nope/);
		assert.match(result.stdout, /create-context/);
	});
});

describe('generated cohort structure', () => {
	test('names the top level table, the pointer table and the members of each cohort, members after their parents', () => {
		const structure = DbContext.$$cohorts;
		const account = structure.cohorts.find(cohort => cohort.root == Account);
		const chat = structure.cohorts.find(cohort => cohort.root == Chat);

		assert.equal(structure.cohorts.length, 2);

		assert.equal(account.pointer, 'account__pointer');
		assert.deepEqual(account.members.map(member => member.type), [Album, Photo]);
		assert.deepEqual(account.members[0].parents, [{ type: Account, column: 'accountId' }]);
		assert.deepEqual(account.members[1].parents, [{ type: Album, column: 'albumId' }]);

		assert.equal(chat.pointer, 'chat__pointer');
		assert.deepEqual(chat.members.map(member => member.type), [Message, Reaction]);
	});

	test('lists every reference to a pointer, except the ids of the top level tables', () => {
		const references = DbContext.$$cohorts.pointerReferences.map(reference => `${reference.type.name}.${reference.column} → ${reference.root.name}`).sort();

		assert.deepEqual(references, [
			'Account.invitedById → Account',
			'Chat.fromAccountId → Account',
			'Chat.toAccountId → Account',
			'Message.senderId → Account',
			'Photo.taggedId → Account',
			'Reaction.accountId → Account'
		]);
	});
});
