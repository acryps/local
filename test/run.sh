#!/bin/sh
# runs the integration tests against three PostgreSQL servers (eu, us, ap on the ports 5401, 5402, 5403)
#
#   ./run.sh                      starts the servers with docker compose, removes them afterwards
#   TEST_KEEP=1 ./run.sh          keeps the containers running after the tests
#   TEST_EXTERNAL=1 ./run.sh      uses servers already running on TEST_HOST (user and password 'local'), recreates their test databases
#   ./run.sh <test files...>      runs only the given compiled test files (.built/move.test.js)
set -e

cd "$(dirname "$0")"

export TEST_HOST="${TEST_HOST:-localhost}"

if [ -n "$TEST_EXTERNAL" ]; then
	for port in 5401 5402 5403; do
		PGHOST="$TEST_HOST" PGPORT="$port" PGUSER=local PGPASSWORD=local ./database/setup.sh
	done
else
	if ! command -v docker > /dev/null 2>&1; then
		echo "docker is not installed, install a docker runtime (Docker Desktop, OrbStack or colima)" >&2
		echo "or run the tests against PostgreSQL servers on the ports 5401, 5402 and 5403 with TEST_EXTERNAL=1" >&2

		exit 1
	fi

	docker compose up --detach --wait --force-recreate

	if [ -z "$TEST_KEEP" ]; then
		trap 'docker compose down --volumes' EXIT
	fi
fi

# the library is tested as it is published
(cd .. && npm run build --silent)

# the context is generated from the eu database, all locations share the schema
export PGHOST="$TEST_HOST" PGPORT=5401 PGUSER=local PGPASSWORD=local

PGDATABASE=plain node ../.built/cli.js create-context

rm -rf .built
npx tsc --project .
node ../.built/cli.js compile

if [ "$#" -gt 0 ]; then
	node --test --test-concurrency=1 "$@"
else
	node --test --test-concurrency=1 '.built/**/*.test.js'
fi
