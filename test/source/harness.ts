import { after, afterEach, before, beforeEach } from 'node:test';
import { Connection } from 'postgrejs';
import { Database, DatabaseConfiguration, DatabaseConnection, DatabaseContext, DatabaseContextConstructor } from '@acryps/local';

/**
 * Locations of the test setup, each its own PostgreSQL server (see docker-compose.yml)
 */
export const tags = ['eu', 'us', 'ap'] as const;
export type Tag = typeof tags[number];

export const host = process.env.TEST_HOST ?? 'localhost';
export const ports: Record<Tag, number> = { eu: 5401, us: 5402, ap: 5403 };

export type DatabaseName = 'plain' | 'generator';

export const connection = (tag: Tag, database: DatabaseName): DatabaseConnection => ({
	tag,
	host,
	database,
	user: 'local',
	password: 'local',
	min: 0,
	max: 4,
	options: { port: ports[tag] }
});

// vlquery logs every (re)connect, enum parameter and failed query, which floods the test output
// the errors of failed queries are still thrown, set TEST_VERBOSE to see the logs
if (!process.env.TEST_VERBOSE) {
	const silence = (method: 'log' | 'warn', pattern: RegExp) => {
		const write = console[method];

		console[method] = (...args: any[]) => {
			if (typeof args[0] != 'string' || !pattern.test(args[0])) {
				write(...args);
			}
		};
	};

	silence('log', /^(connecting to database|connected to database|reconnect|enum$)/);
	silence('warn', /^(query \d+ failed|database connection failed)/);
}

/**
 * Direct connections to the test databases, bypassing the library, used to arrange and inspect the stored state
 */
export class Inspector {
	private readonly connections = new Map<string, Promise<Connection>>();

	constructor(private readonly database: DatabaseName) {}

	/**
	 * Rows of the query as objects
	 */
	async query<TRow = Record<string, any>>(tag: Tag, sql: string, params: unknown[] = []): Promise<TRow[]> {
		const connection = await this.connection(tag);
		const result = await connection.query(sql, { params, objectRows: true });

		return (result.rows ?? []) as TRow[];
	}

	async execute(tag: Tag, sql: string) {
		await (await this.connection(tag)).execute(sql);
	}

	/**
	 * Target of the pointer in the database, undefined if the database has no such pointer
	 */
	async pointer(tag: Tag, pointerTable: string, id: string): Promise<string | undefined> {
		const [row] = await this.query<{ target: string }>(tag, `SELECT target FROM "${pointerTable}" WHERE id = $1`, [id]);

		return row?.target;
	}

	/**
	 * Targets of the pointer in every database, keyed by tag, missing pointers are left out
	 */
	async pointers(pointerTable: string, id: string) {
		const targets: Partial<Record<Tag, string>> = {};

		for (let tag of tags) {
			const target = await this.pointer(tag, pointerTable, id);

			if (target !== undefined) {
				targets[tag] = target;
			}
		}

		return targets;
	}

	/**
	 * Tags of the databases storing a row with the id in the table
	 */
	async storedIn(table: string, id: string): Promise<Tag[]> {
		const stored: Tag[] = [];

		for (let tag of tags) {
			const [row] = await this.query(tag, `SELECT id FROM "${table}" WHERE id = $1`, [id]);

			if (row) {
				stored.push(tag);
			}
		}

		return stored;
	}

	async count(tag: Tag, table: string, where = 'TRUE', params: unknown[] = []) {
		const [row] = await this.query<{ count: string }>(tag, `SELECT COUNT(*) AS count FROM "${table}" WHERE ${where}`, params);

		return +row.count;
	}

	/**
	 * Number of other open connections to the database of the location, the connection of the inspector is not counted
	 */
	async otherConnections(tag: Tag) {
		const [row] = await this.query<{ count: string }>(tag, `SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname = current_database() AND pid != pg_backend_pid()`);

		return +row.count;
	}

	/**
	 * Empties every table of every location
	 */
	async reset() {
		for (let tag of tags) {
			const tables = await this.query<{ name: string }>(tag, `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`);

			if (tables.length) {
				await this.execute(tag, `TRUNCATE ${tables.map(table => `"${table.name}"`).join(', ')} RESTART IDENTITY CASCADE`);
			}
		}
	}

	async close() {
		const connections = [...this.connections.values()];
		this.connections.clear();

		await Promise.all(connections.map(async connection => (await connection).close()));
	}

	private connection(tag: Tag) {
		if (!this.connections.has(tag)) {
			this.connections.set(tag, (async () => {
				const connection = new Connection({ host, port: ports[tag], database: this.database, user: 'local', password: 'local' });
				await connection.connect();

				return connection;
			})());
		}

		return this.connections.get(tag)!;
	}
}

/**
 * Prepares a test file: one database per location, an inspector and empty tables before each test
 *
 * the databases are created once per file and closed after it, so the test process can exit
 */
export const useLocations = <TContext extends DatabaseContext>(context: DatabaseContextConstructor<TContext>, database: DatabaseName, configure: Partial<DatabaseConfiguration<TContext>> = {}) => {
	const inspector = new Inspector(database);
	const locations = {} as Record<Tag, Database<TContext>>;
	const opened: Database<any>[] = [];

	before(async () => {
		for (let tag of tags) {
			// Object.assign instead of a spread, the query compiler of vlquery can not parse spreads
			locations[tag] = new Database(Object.assign({
				context,
				local: connection(tag, database),
				remotes: tags.filter(other => other != tag).map(other => connection(other, database))
			}, configure));

			await locations[tag].connect();
			opened.push(locations[tag]);
		}
	});

	beforeEach(() => inspector.reset());

	after(async () => {
		await Promise.all(opened.map(database => database.close()));
		await inspector.close();
	});

	return { locations, inspector };
};

/**
 * Creates databases in a test and closes them once it is done
 */
export const useScopedDatabases = () => {
	const opened: Database<any>[] = [];

	afterEach(async () => {
		await Promise.all(opened.splice(0).map(database => database.close()));
	});

	return <TContext extends DatabaseContext>(configuration: DatabaseConfiguration<TContext>) => {
		const database = new Database(configuration);
		opened.push(database);

		return database;
	};
};

export const wait = (milliseconds: number) => new Promise(done => setTimeout(done, milliseconds));
