-- 0031_utility_connection.down.sql : reverse of 0031_utility_connection.up.sql.
-- Documented data loss: connections, incomer assignments, sanctioned loads and bill dates. The contract MDI setting
-- was never changed, so it is as before.
DROP TRIGGER utility_connection_for_new_site ON public.site;
DROP FUNCTION app.utility_connection_for_new_site();
DROP TABLE app.billing_period;
DROP TABLE app.sanctioned_load;
DROP TABLE app.utility_incomer;
DROP FUNCTION app.utility_incomer_same_site();
DROP TABLE app.utility_connection;
