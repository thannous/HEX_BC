begin;

-- PostgREST loads its schema cache on its own authenticator connections, which the platform limits to 8 s. On 30
-- November 2026 one cancelled load answered 126 requests with 503 PGRST002 in two minutes; after the 27 November restart
-- the service needed about 18 minutes to obtain a schema cache. Good loads took 1.0 to 4.2 s that day.
--
-- The load, and PostgREST's other internal queries (server version, in-database config, role settings), get 90 s:
-- twenty times the slowest good load, under the database's 120 s. Requests do not: PostgREST applies the impersonated
-- role's own settings to each request's transaction, and a role without its own statement_timeout keeps the connection's.
-- So every role authenticator can impersonate (anon, authenticated, service_role) states today's limit here, and
-- service_role, which inherited authenticator's 8 s, gets its own. lock_timeout (8 s on authenticator) is unchanged.
alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';
alter role service_role set statement_timeout = '8s';
alter role authenticator set statement_timeout = '90s';

-- Re-reads the roles' settings without loading the schema cache. The pool's connections take authenticator's new value
-- as they are replaced: after an idle period, at the end of their lifetime, or after the next successful schema load.
notify pgrst, 'reload config';

commit;
