# Integration Tests
The library is tested against three PostgreSQL servers, one per location (`eu`, `us`, `ap`), like a geo-distributed deployment.

```sh
npm test                          # starts the servers with docker compose, removes them afterwards
TEST_KEEP=1 npm test              # keeps the containers running
TEST_EXTERNAL=1 npm test          # uses servers already running on TEST_HOST (default localhost), ports 5401, 5402, 5403
./test/run.sh .built/move.test.js # runs single test files (paths relative to test/)
TEST_VERBOSE=1 npm test           # shows the logs of vlquery (connections, failed queries)
```

External servers need a superuser `local` with the password `local`. Their `plain` and `generator` databases are recreated on every run.

## Steps of a run
1. `database/setup.sh` creates the databases of each location and applies `database/plain.sql`
2. the library is built (`npm run build`), the tests use it as published (`@acryps/local` resolves to the package itself)
3. `acryps-local create-context` generates `source/managed/plain.ts` from the eu database
4. the tests are compiled with `tsc`, then `acryps-local compile` compiles their queries
5. `node --test` runs the test files one after another, as they share the databases. Each file runs in its own process

## Schemas
- `plain`: two cohorts, `account → album → photo` and `chat → message → reaction`, references between them through pointers, a table outside of cohorts (`country`), a view, an enum, `jsonb`, `bytea` and timestamps

## Test files
| File | Covers |
| --- | --- |
| `create.test.ts` | create of top level entities, members and local entities, pointers given to referenced databases, `createDuplicate` |
| `find.test.ts` | `find` of each kind of set, views, exposed set methods, stale, deleted, circular and unknown pointers |
| `query.test.ts` | scoped terminal methods, merging (order, nulls, ties, skip, limit, page), member and local queries |
| `references.test.ts` | `fetch`, `related`, `include`, `includeTree`, `backload`, databases remembered for loaded items |
| `write.test.ts` | `update` and `delete` of each kind of entity, pointer ids, items created by hand |
| `move.test.ts` | moves between databases, stored values, pointers copied and created along, interrupted moves, invalid moves |
| `generator.test.ts` | `create-context` output, every validation rule, configuration errors, the generated cohort structure |
| `connection.test.ts` | configuration, connecting on demand, idle timeout, closing |

Transactions and concurrent operations are not tested: operations spanning multiple databases are not atomic and concurrent moves are not coordinated.

## Writing tests
Queries are compiled by vlquery from the built javascript, which it parses with esprima: object spreads (`{ ...object }`) can not be parsed, a file containing one is left uncompiled. Use `Object.assign` instead.

The proxy types of vlquery do not allow comparing strings or ordering numbers (`account.score >= 5`), such filters type their parameter as `any`: `where((account: any) => account.score >= 5)`.
