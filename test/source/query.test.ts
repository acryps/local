import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DbContext } from './managed/plain';
import { useLocations } from './harness';
import { Fixtures, names } from './fixtures';

const { locations, inspector } = useLocations(DbContext, 'plain');
const fixtures = new Fixtures(locations);

const day = (day: number) => new Date(`2026-01-0${day}T00:00:00Z`);

/**
 * Accounts as seen from eu
 *
 * - local: alice, bob
 * - remote, known by eu: carol, dave (us), erin (ap)
 * - remote, unknown to eu: frank (ap), george (us)
 */
const seed = async () => {
	const accounts = {
		alice: await fixtures.account('eu', 'alice', { score: 10, created: day(1) }),
		bob: await fixtures.account('eu', 'bob', { score: null, created: day(3) }),
		carol: await fixtures.remoteAccount('eu', 'us', 'carol', { score: 5, created: day(2) }),
		dave: await fixtures.remoteAccount('eu', 'us', 'dave', { score: 20, created: day(5) }),
		erin: await fixtures.remoteAccount('eu', 'ap', 'erin', { score: null, created: day(4) }),
		frank: await fixtures.account('ap', 'frank', { score: 1, created: day(6) }),
		george: await fixtures.account('us', 'george', { score: 2, created: day(7) })
	};

	return accounts;
};

describe('scopes of top level queries', () => {
	test('toArrayLocal reads the local database', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).toArrayLocal()), ['alice', 'bob']);
	});

	test('toArrayRemote reads the cohorts the local database has pointers to', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).toArrayRemote()), ['carol', 'dave', 'erin']);
	});

	test('toArrayAll reads both, unknown cohorts of other databases are not read', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).toArrayAll()), ['alice', 'bob', 'carol', 'dave', 'erin']);
	});

	test('count sums the counts of the databases', async () => {
		await seed();

		assert.equal(await locations.eu.sets.account.countLocal(), 2);
		assert.equal(await locations.eu.sets.account.countRemote(), 3);
		assert.equal(await locations.eu.sets.account.countAll(), 5);
		assert.equal(await locations.eu.sets.account.where((account: any) => account.score >= 5).countAll(), 3);
	});

	test('a database storing cohorts which do not point elsewhere reads nothing remote', async () => {
		await seed();

		// ap stores erin and frank, both target ap itself
		assert.deepEqual(names(await locations.ap.sets.account.orderByAscending(account => account.username).toArrayLocal()), ['erin', 'frank']);
		assert.deepEqual(await locations.ap.sets.account.toArrayRemote(), []);
		assert.equal(await locations.ap.sets.account.countRemote(), 0);
	});

	test('empty databases return empty results', async () => {
		assert.deepEqual(await locations.eu.sets.account.toArrayAll(), []);
		assert.equal(await locations.eu.sets.account.countAll(), 0);
		assert.equal(await locations.eu.sets.account.firstAll(), undefined);
		await assert.rejects(locations.eu.sets.account.singleAll(), /Single query returned no items/);
	});

	test('a cohort moved back is read from the database storing it only', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		// moved back, eu stores the cohort, us targets eu
		await locations.eu.move(account, 'eu');

		assert.equal(await locations.eu.sets.account.countAll(), 1);
		assert.equal(await locations.us.sets.account.countAll(), 1);
		assert.equal(await locations.us.sets.account.countLocal(), 0);
	});
});

describe('filters of top level queries', () => {
	test('where filters each database', async () => {
		await seed();

		const found = await locations.eu.sets.account.where((account: any) => account.score >= 5).orderByDescending((account: any) => account.score).toArrayAll();

		assert.deepEqual(names(found), ['dave', 'alice', 'carol']);
	});

	test('where with captured values and logical operators', async () => {
		await seed();

		const minimum = 5;
		const excluded = 'dave';

		const found = await locations.eu.sets.account
			.where((account: any) => account.score >= minimum && account.username != excluded)
			.where((account: any) => account.score == null || account.score < 15)
			.orderByAscending(account => account.username)
			.toArrayAll();

		assert.deepEqual(names(found), ['alice', 'carol']);
	});

	test('firstLocal, firstRemote and firstAll take a filter', async () => {
		await seed();

		assert.equal(await locations.eu.sets.account.firstLocal((account: any) => account.username == 'dave'), undefined);
		assert.equal((await locations.eu.sets.account.firstRemote((account: any) => account.username == 'dave')).username, 'dave');
		assert.equal((await locations.eu.sets.account.firstAll((account: any) => account.username == 'dave')).username, 'dave');
		assert.equal((await locations.eu.sets.account.firstLocal((account: any) => account.username == 'bob')).username, 'bob');
	});

	test('first respects the order across databases', async () => {
		await seed();

		assert.equal((await locations.eu.sets.account.orderByDescending(account => account.score).firstAll(account => account.score != null)).username, 'dave');
		assert.equal((await locations.eu.sets.account.orderByAscending(account => account.created).firstAll()).username, 'alice');
		assert.equal((await locations.eu.sets.account.orderByAscending(account => account.created).firstRemote()).username, 'carol');
	});

	test('singleLocal, singleRemote and singleAll return the only match', async () => {
		await seed();

		assert.equal((await locations.eu.sets.account.singleLocal((account: any) => account.username == 'alice')).username, 'alice');
		assert.equal((await locations.eu.sets.account.singleRemote((account: any) => account.username == 'erin')).username, 'erin');
		assert.equal((await locations.eu.sets.account.singleAll((account: any) => account.username == 'erin')).username, 'erin');
		assert.equal((await locations.eu.sets.account.where(account => account.score == 20).singleAll()).username, 'dave');
	});

	test('single throws without a match', async () => {
		await seed();

		await assert.rejects(locations.eu.sets.account.singleLocal((account: any) => account.username == 'erin'), /Single query returned no items/);
		await assert.rejects(locations.eu.sets.account.singleAll((account: any) => account.username == 'frank'), /Single query returned no items/);
	});

	test('single throws with multiple matches in one database', async () => {
		await seed();

		await assert.rejects(locations.eu.sets.account.singleLocal(), /Single query returned multiple items/);
		await assert.rejects(locations.eu.sets.account.singleRemote((account: any) => account.score >= 5), /Single query returned multiple items/);
	});

	test('singleAll throws when each database holds one match', async () => {
		await fixtures.account('eu', 'twin');
		await fixtures.remoteAccount('eu', 'us', 'twin');

		assert.ok(await locations.eu.sets.account.singleLocal((account: any) => account.username == 'twin'));
		assert.ok(await locations.eu.sets.account.singleRemote((account: any) => account.username == 'twin'));
		await assert.rejects(locations.eu.sets.account.singleAll((account: any) => account.username == 'twin'), /Single query returned multiple items/);
	});
});

describe('merging the results of multiple databases', () => {
	test('orders by a column ascending and descending', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.created).toArrayAll()), ['alice', 'carol', 'bob', 'erin', 'dave']);
		assert.deepEqual(names(await locations.eu.sets.account.orderByDescending(account => account.created).toArrayAll()), ['dave', 'erin', 'bob', 'carol', 'alice']);
	});

	test('orders nulls like PostgreSQL: last ascending, first descending', async () => {
		await seed();

		const ascending = names(await locations.eu.sets.account.orderByAscending(account => account.score).toArrayAll());
		const descending = names(await locations.eu.sets.account.orderByDescending(account => account.score).toArrayAll());

		assert.deepEqual(ascending.slice(0, 3), ['carol', 'alice', 'dave']);
		assert.deepEqual(ascending.slice(3).sort(), ['bob', 'erin']);

		assert.deepEqual(descending.slice(0, 2).sort(), ['bob', 'erin']);
		assert.deepEqual(descending.slice(2), ['dave', 'alice', 'carol']);

		// a single database orders the same way
		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.score).toArrayLocal()), ['alice', 'bob']);
		assert.deepEqual(names(await locations.eu.sets.account.orderByDescending(account => account.score).toArrayLocal()), ['bob', 'alice']);
	});

	test('orders by multiple columns, the later ones break ties', async () => {
		await fixtures.account('eu', 'b', { score: 1 });
		await fixtures.remoteAccount('eu', 'us', 'a', { score: 1 });
		await fixtures.remoteAccount('eu', 'ap', 'c', { score: 0 });
		await fixtures.account('eu', 'd', { score: 0 });

		const found = await locations.eu.sets.account
			.orderByDescending(account => account.score)
			.orderByAscending(account => account.username)
			.toArrayAll();

		assert.deepEqual(names(found), ['a', 'b', 'c', 'd']);
	});

	test('equal items keep the order of their databases, local first', async () => {
		const created = day(1);

		await fixtures.remoteAccount('us', 'eu', 'remote', { created });
		await fixtures.account('us', 'local', { created });

		assert.deepEqual(names(await locations.us.sets.account.orderByAscending(account => account.created).toArrayAll()), ['local', 'remote']);
		assert.deepEqual(names(await locations.us.sets.account.orderByDescending(account => account.created).toArrayAll()), ['local', 'remote']);
	});

	test('strings are compared by their code points, not by the collation of the database', async () => {
		await fixtures.account('eu', 'Zed');
		await fixtures.remoteAccount('eu', 'us', 'adam');

		// 'Z' (U+005A) is before 'a' (U+0061)
		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).toArrayAll()), ['Zed', 'adam']);
	});

	test('limit cuts the merged items', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).limit(2).toArrayAll()), ['alice', 'bob']);
		assert.deepEqual(names(await locations.eu.sets.account.orderByDescending(account => account.username).limit(2).toArrayAll()), ['erin', 'dave']);
		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).limit(2).toArrayRemote()), ['carol', 'dave']);
	});

	test('skip skips over the merged items', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).skip(3).toArrayAll()), ['dave', 'erin']);
		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).skip(1).limit(2).toArrayAll()), ['bob', 'carol']);
		assert.deepEqual(await locations.eu.sets.account.skip(10).toArrayAll(), []);
	});

	test('page selects a page of the merged items', async () => {
		await seed();

		const query = locations.eu.sets.account.orderByAscending(account => account.username);

		assert.deepEqual(names(await query.page(0, 2).toArrayAll()), ['alice', 'bob']);
		assert.deepEqual(names(await query.page(1, 2).toArrayAll()), ['carol', 'dave']);
		assert.deepEqual(names(await query.page(2, 2).toArrayAll()), ['erin']);
		assert.deepEqual(names(await query.page(3, 2).toArrayAll()), []);
	});

	test('the last of skip, limit and page wins', async () => {
		await seed();

		const query = locations.eu.sets.account.orderByAscending(account => account.username);

		assert.deepEqual(names(await query.page(1, 2).limit(1).toArrayAll()), ['carol']);
		assert.deepEqual(names(await query.limit(1).page(0, 3).toArrayAll()), ['alice', 'bob', 'carol']);
	});

	test('a single database runs skip, limit and page itself', async () => {
		await seed();

		assert.deepEqual(names(await locations.eu.sets.account.orderByAscending(account => account.username).skip(1).limit(1).toArrayLocal()), ['bob']);
		assert.deepEqual(names(await locations.ap.sets.account.orderByAscending(account => account.username).page(1, 1).toArrayAll()), ['frank']);
	});

	test('can not be ordered through a reference', async () => {
		await seed();

		const query = locations.eu.sets.account.orderByAscending(account => account.country.name);

		await assert.rejects(query.toArrayAll(), /Query of 'Account' reading multiple databases can only be ordered by its columns/);

		// a single database orders through the reference itself
		assert.equal((await query.toArrayLocal()).length, 2);
	});

	test('the sorted columns are loaded even when the included tree leaves them out', async () => {
		await seed();

		const found = await locations.eu.sets.account
			.includeTree({ username: true })
			.orderByAscending(account => account.created)
			.toArrayAll();

		assert.deepEqual(names(found), ['alice', 'carol', 'bob', 'erin', 'dave']);
	});

	test('without an order the items of each database are concatenated, local first', async () => {
		await seed();

		const found = names(await locations.eu.sets.account.toArrayAll());

		assert.deepEqual(found.slice(0, 2).sort(), ['alice', 'bob']);
		assert.deepEqual(found.slice(2).sort(), ['carol', 'dave', 'erin']);
	});
});

describe('query building', () => {
	test('queries are immutable, each chained method returns a new query', async () => {
		await seed();

		const base = locations.eu.sets.account.where(account => account.score != null);
		const ordered = base.orderByDescending(account => account.score);
		const limited = ordered.limit(1);

		assert.equal(await base.countAll(), 5 - 2);
		assert.deepEqual(names(await ordered.toArrayAll()), ['dave', 'alice', 'carol']);
		assert.deepEqual(names(await limited.toArrayAll()), ['dave']);
		assert.equal((await base.toArrayAll()).length, 3);
	});

	test('toQuery starts a query', async () => {
		await seed();

		assert.equal(await locations.eu.sets.account.toQuery().countAll(), 5);
		assert.equal(await locations.eu.sets.album.toQuery().count(), 0);
	});

	test('a query can be run multiple times', async () => {
		await seed();

		const query = locations.eu.sets.account.orderByAscending(account => account.username);

		assert.deepEqual(await query.toArrayAll().then(names), await query.toArrayAll().then(names));
	});
});

describe('stale pointers met by queries', () => {
	test('remote queries follow and update stale pointers', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');

		await locations.us.move(await locations.us.sets.account.find(account.id), 'ap');

		assert.deepEqual(names(await locations.eu.sets.account.toArrayRemote()), ['bob']);
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), 'ap');
	});

	test('remote queries skip deleted cohorts and delete their pointers', async () => {
		const account = await fixtures.remoteAccount('eu', 'us', 'bob');
		await fixtures.remoteAccount('eu', 'us', 'carol');

		await locations.us.delete(await locations.us.sets.account.find(account.id));

		assert.deepEqual(names(await locations.eu.sets.account.toArrayRemote()), ['carol']);
		assert.equal(await inspector.pointer('eu', 'account__pointer', account.id), undefined);
	});
});

describe('queries of other tables', () => {
	test('cohort members read the local database only', async () => {
		const alice = await fixtures.account('eu', 'alice');
		const bob = await fixtures.remoteAccount('eu', 'us', 'bob');

		await fixtures.album('eu', alice.id, 'local');
		await fixtures.album('eu', bob.id, 'remote');

		assert.deepEqual(names(await locations.eu.sets.album.toArray()), ['local']);
		assert.deepEqual(names(await locations.us.sets.album.toArray()), ['remote']);
		assert.equal(await locations.eu.sets.album.where(album => album.accountId == bob.id).count(), 0);
	});

	test('cohort members support the query methods', async () => {
		const alice = await fixtures.account('eu', 'alice');

		for (let name of ['c', 'a', 'd', 'b']) {
			await fixtures.album('eu', alice.id, name);
		}

		assert.deepEqual(names(await locations.eu.sets.album.orderByAscending(album => album.name).toArray()), ['a', 'b', 'c', 'd']);
		assert.deepEqual(names(await locations.eu.sets.album.orderByDescending(album => album.name).skip(1).limit(2).toArray()), ['c', 'b']);
		assert.deepEqual(names(await locations.eu.sets.album.orderByAscending(album => album.name).page(1, 3).toArray()), ['d']);
		assert.equal((await locations.eu.sets.album.first((album: any) => album.name == 'c')).name, 'c');
		assert.equal((await locations.eu.sets.album.single((album: any) => album.name == 'd')).name, 'd');
		assert.equal(await locations.eu.sets.album.where((album: any) => album.name != 'a').count(), 3);
		await assert.rejects(locations.eu.sets.album.single(), /multiple/);
	});

	test('tables which are not part of a cohort read the local database', async () => {
		await fixtures.country('eu', 'Switzerland');
		await fixtures.country('eu', 'Austria');
		await fixtures.country('us', 'Canada');

		assert.deepEqual(names(await locations.eu.sets.country.orderByAscending(country => country.name).toArray()), ['Austria', 'Switzerland']);
		assert.equal((await locations.us.sets.country.single()).name, 'Canada');
		assert.equal(await locations.ap.sets.country.count(), 0);
	});
});
