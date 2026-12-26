/**
 * Write routes (non-GET in ROUTE_ACCESS) that are allowed to have no `audit.record(` call in their controller
 * method, each with a written reason (G4). Keep this list short: a new write route must be audited in its
 * own PR, or be added here with a reason a reviewer accepts.
 */
export const AUDIT_ALLOWLIST: Record<string, string> = {
  'PATCH /users/:id':
    'Audited in UsersService.update (user_update), in the same transaction as the change.',
  'DELETE /users/:id/sessions':
    'Audited in UsersService.revokeSessions (user_sessions_revoke), in the same transaction as the change.',
  'POST /users':
    'Audited in UsersService.create (user_create), in the same transaction as the new row.',
  'POST /users/:id/password':
    'Audited in UsersService.resetPassword (user_password_reset), in the same transaction as the change.',
  'PUT /hierarchy':
    'Audited in HierarchyService.save (action hierarchy.save), the controller only delegates.',
  'PUT /weather/location':
    'Audited in SystemSettingsService.set (weather_location_update), the controller only delegates.',
  'PUT /cost/tariff':
    'Audited in CostService.setTariff (tariff_update, old and new rates; SQL Server only), the controller only delegates.',
  'POST /cost/tariff/versions/preview': 'Writes nothing: it works out what a change would do.',
  'POST /cost/tariff/versions':
    'Audited in TariffVersionsService.apply (tariff_version_create), the controller only delegates.',
  'PUT /cost/tariff/versions/:id':
    'Audited in TariffVersionsService.apply (tariff_version_update, old and new values), the controller only delegates.',
  'DELETE /cost/tariff/versions/:id':
    'Audited in TariffVersionsService.apply (tariff_version_delete), the controller only delegates.',
  'PUT /settings/site/:siteId/week-start':
    'Audited in ProductionCalendarService.setWeekStart (settings_update, old and new day), the controller only delegates.',
  'POST /settings/site/:siteId/production-calendar':
    'Audited in ProductionCalendarService.create (production_calendar_create), the controller only delegates.',
  'PUT /settings/site/:siteId/production-calendar/:id':
    'Audited in ProductionCalendarService.update (production_calendar_update, old and new values), the controller only delegates.',
  'DELETE /settings/site/:siteId/production-calendar/:id':
    'Audited in ProductionCalendarService.remove (production_calendar_delete), the controller only delegates.',
  'POST /library/items': 'Audited in LibraryService.create (library_create).',
  'PUT /library/items/:id': 'Audited in LibraryService.update (library_update).',
  'PATCH /library/items/:id': 'Audited in LibraryService.rename (library_rename).',
  'DELETE /library/items/:id': 'Audited in LibraryService.remove (library_delete).',
  'POST /reports/preview':
    'Read-only: builds a report model for the screen and stores nothing, so there is nothing to audit.',
  'POST /reports/runs':
    'Audited in ReportsService.submit (report_run, outcome queued) in the same admission as the run row; a failed run is audited by the runner (outcome failed).',
  'POST /alarms/rules/preview':
    'Read-only dry run of a rule document over history: it writes nothing, so there is nothing to audit.',
};
