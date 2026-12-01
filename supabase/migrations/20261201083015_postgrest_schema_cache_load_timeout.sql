begin;

-- PostgREST loads its schema cache on its own authenticator connections, which the platform limits to 8 s. On 30
-- November 2026 one cancelled load answered 126 requests with 503 PGRST002 in two minutes; after the 27 November restart
-- the service needed about 18 minutes to obtain a schema cache. Good loads took 1.0 to 4.2 s that day.
--
-- authenticator's limit applies to the load and to PostgREST's other internal queries (server version, in-database
-- config, role settings). PostgREST also applies each impersonated role's own statement_timeout to that role's
-- requests, but only while it holds the roles' settings: when it fails to read them (pool busy, lock or statement
-- timeout), it carries on without them, without retrying, until its next successful read, and every request then runs
-- with authenticator's limit. 30 s is therefore both the load's limit, seven times the slowest good load, and the worst
-- case of a request. Every role authenticator can impersonate (anon, authenticated, service_role) states its own limit
-- here; service_role, which inherited authenticator's 8 s, gets its own 8 s. lock_timeout (8 s on authenticator) is
-- unchanged.
alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';
alter role service_role set statement_timeout = '8s';
alter role authenticator set statement_timeout = '30s';

-- Re-reads the roles' settings without loading the schema cache. The pool's connections take authenticator's new value
-- as they are replaced: after an idle period, at the end of their lifetime, or after the next successful schema load.
notify pgrst, 'reload config';

commit;
