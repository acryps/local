#!/bin/sh
# (re)creates the test databases of one location and applies their schemas
#
# - plain: schema used by the tests of the library
# - generator: empty, the generator tests create their schemas in it
#
# the server is selected with the PG environment variables (PGHOST, PGPORT, PGUSER, PGPASSWORD)
# inside the docker container, it runs as an init script with the schemas mounted to SCHEMA_DIRECTORY
set -e

schemas="${SCHEMA_DIRECTORY:-$(dirname "$0")}"

run() {
	PGOPTIONS="--client-min-messages=warning" psql --quiet --set ON_ERROR_STOP=1 "$@"
}

for database in plain generator; do
	run --dbname postgres --command "DROP DATABASE IF EXISTS $database WITH (FORCE)"
	run --dbname postgres --command "CREATE DATABASE $database"
done

run --dbname plain --file "$schemas/plain.sql"
