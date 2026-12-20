import { describe, expect, it } from 'vitest';
import { chooseTicketLocation } from '../src/domain/locations.js';
import { addMonths, autoFieldValue, DEFAULT_STATUSES, descendantIds, deviceConfigFrom, fieldListSchema, nextInventoryNumber, statusChangeProblem,
  treeParentProblem, validateCustomValues } from '../src/domain/devices.js';
import { announcementVisible } from '../src/http/routes/announcements.js';
import { canRate, satisfactionConfigFrom } from '../src/http/routes/feedback.js';

describe('ticket location', () => {
  it('takes the only location of a person without asking', () => {
    expect(chooseTicketLocation(['nord'], undefined, false, false)).toEqual({ locationId: 'nord' });
  });

  it('requires a choice when a person has several locations', () => {
    expect(chooseTicketLocation(['nord', 'sued'], undefined, false, false)).toEqual({ problem: 'location_required' });
    expect(chooseTicketLocation(['nord', 'sued'], null, false, false)).toEqual({ problem: 'location_required' });
    expect(chooseTicketLocation(['nord', 'sued'], 'sued', false, false)).toEqual({ locationId: 'sued' });
  });

  it('leaves the location empty for people without one', () => {
    expect(chooseTicketLocation([], undefined, false, false)).toEqual({ locationId: null });
  });

  it('refuses foreign locations for people, but lets admins pick any active one', () => {
    expect(chooseTicketLocation(['nord'], 'sued', true, false)).toEqual({ problem: 'invalid_location' });
    expect(chooseTicketLocation(['nord'], 'sued', true, true)).toEqual({ locationId: 'sued' });
    expect(chooseTicketLocation(['nord'], 'archiviert', false, true)).toEqual({ problem: 'invalid_location' });
  });
});

describe('device inventory numbers', () => {
  it('continues after the highest number with the same prefix', () => {
    expect(nextInventoryNumber([], 'INV-', 5)).toBe('INV-00001');
    expect(nextInventoryNumber(['INV-00007', 'INV-00012', 'INV-00003'], 'INV-', 5)).toBe('INV-00013');
  });

  it('ignores other prefixes and hand-written numbers', () => {
    expect(nextInventoryNumber(['PC-00099', 'INV-ALT-4', 'INV-00002'], 'INV-', 5)).toBe('INV-00003');
    expect(nextInventoryNumber(['IT9'], 'IT', 3)).toBe('IT010');
  });

  it('uses sensible defaults until device settings are saved', () => {
    const config = deviceConfigFrom({});
    expect(config).toMatchObject({ inventoryPrefix: 'IT-', numberPadding: 6, showToUsers: true, sharedDefectReports: true, warrantyWarningDays: 30, currency: 'EUR', transitions: {} });
    expect(config.statuses.map(status => status.key)).toEqual(DEFAULT_STATUSES.map(status => status.key));
    expect(deviceConfigFrom({ deviceConfig: { inventoryPrefix: '', numberPadding: 3, showToUsers: false, statuses: [{ key: 'x', tone: 'ok', assignable: true, locked: false }] } }))
      .toMatchObject({ inventoryPrefix: '', numberPadding: 3, showToUsers: false, statuses: DEFAULT_STATUSES });
  });
});

describe('device status labels', () => {
  it('omits undefined labels for built-in statuses and preserves custom labels', () => {
    const config = deviceConfigFrom({ deviceConfig: { statuses: [
      { key: 'in_use', label: undefined, tone: 'ok', assignable: true, locked: false },
      { key: 'repair', label: 'In Reparatur', tone: 'warn', assignable: false, locked: false }
    ] } });
    expect(config.statuses).toHaveLength(2);
    expect(Object.hasOwn(config.statuses[0]!, 'label')).toBe(false);
    expect(config.statuses[1]!.label).toBe('In Reparatur');
  });
});

describe('device lifecycle', () => {
  const config = { ...deviceConfigFrom({}), transitions: { in_stock: ['in_use', 'retired'] } };

  it('only accepts known statuses', () => {
    expect(statusChangeProblem(config, null, 'in_stock', false)).toBeNull();
    expect(statusChangeProblem(config, null, 'unknown', true)).toBe('invalid_status');
  });

  it('keeps retired devices locked without the lifecycle right', () => {
    expect(statusChangeProblem(config, 'retired', 'in_use', false)).toBe('status_locked');
    expect(statusChangeProblem(config, 'retired', 'in_use', true)).toBeNull();
  });

  it('follows configured transitions', () => {
    expect(statusChangeProblem(config, 'in_stock', 'in_use', false)).toBeNull();
    expect(statusChangeProblem(config, 'in_stock', 'loaned', false)).toBe('status_transition_not_allowed');
    expect(statusChangeProblem(config, 'in_stock', 'loaned', true)).toBeNull();
    expect(statusChangeProblem(config, 'in_use', 'loaned', false)).toBeNull();
  });
});

describe('custom asset fields', () => {
  const fields = fieldListSchema.parse([
    { key: 'ram', label: 'RAM', type: 'number', required: true, min: 1, max: 1024 },
    { key: 'os', label: 'OS', type: 'select', options: ['Windows', 'Linux'], default: 'Linux' },
    { key: 'asset_tag', label: 'Tag', type: 'auto', autoTemplate: '{category}-{seq:3}' },
    { key: 'budget', label: 'Budget', type: 'currency', editPermission: 'settingsDevices' },
    { key: 'owner', label: 'Owner', type: 'user' }
  ]);
  const owner = '0f2d8a3c-0000-4000-8000-000000000001';

  it('validates types, ranges and options and applies defaults on creation', () => {
    const result = validateCustomValues(fields, { ram: '16', owner }, {}, { creating: true, canEditRestricted: false });
    expect(result.problems).toEqual([]);
    expect(result.values).toEqual({ ram: 16, os: 'Linux', owner });
    expect(result.references.users).toEqual([owner]);
    expect(validateCustomValues(fields, { ram: 0, os: 'Mac' }, {}, { creating: true, canEditRestricted: true }).problems)
      .toEqual([{ key: 'ram', problem: 'out_of_range' }, { key: 'os', problem: 'invalid_option' }]);
    expect(validateCustomValues(fields, {}, {}, { creating: true, canEditRestricted: true }).problems).toEqual([{ key: 'ram', problem: 'required' }]);
  });

  it('keeps stored and automatic values and protects restricted fields', () => {
    const previous = { ram: 8, asset_tag: 'NB-007', budget: 100 };
    const kept = validateCustomValues(fields, { asset_tag: 'changed' }, previous, { creating: false, canEditRestricted: false });
    expect(kept.values).toMatchObject({ ram: 8, asset_tag: 'NB-007', budget: 100 });
    expect(validateCustomValues(fields, { budget: 200 }, previous, { creating: false, canEditRestricted: false }).problems).toEqual([{ key: 'budget', problem: 'field_not_editable' }]);
    expect(validateCustomValues(fields, { budget: 200 }, previous, { creating: false, canEditRestricted: true }).values.budget).toBe(200);
  });

  it('rejects select fields without options and duplicate keys', () => {
    expect(fieldListSchema.safeParse([{ key: 'a', label: 'A', type: 'select' }]).success).toBe(false);
    expect(fieldListSchema.safeParse([{ key: 'a', label: 'A', type: 'text' }, { key: 'a', label: 'B', type: 'text' }]).success).toBe(false);
  });

  it('builds automatic values from a template', () => {
    expect(autoFieldValue('{category}-{year}-{seq:4}', { seq: 7, year: 2026, inventory: 'IT-000001', category: 'NB' })).toBe('NB-2026-0007');
    expect(autoFieldValue('{inventory}/{seq}', { seq: 12, year: 2026, inventory: 'IT-000001', category: 'NB' })).toBe('IT-000001/12');
  });
});

describe('asset dates and trees', () => {
  it('adds months and clamps to the end of the month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2027-11-15', 3)).toBe('2028-02-15');
    expect(addMonths('2026-06-30', 12)).toBe('2027-06-30');
  });

  it('finds descendants and refuses cycles', () => {
    const nodes = [{ id: 'site', parent_id: null }, { id: 'building', parent_id: 'site' }, { id: 'room', parent_id: 'building' }, { id: 'other', parent_id: null }];
    expect(descendantIds(nodes, 'site')).toEqual(['site', 'building', 'room']);
    expect(treeParentProblem(nodes, 'site', 'room')).toBe('parent_cycle');
    expect(treeParentProblem(nodes, 'site', 'site')).toBe('parent_cycle');
    expect(treeParentProblem(nodes, 'room', 'other')).toBeNull();
    expect(treeParentProblem(nodes, null, 'missing')).toBe('invalid_parent');
  });
});

describe('announcements', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const base = { audience: 'all', location_id: null, starts_at: null, ends_at: null };
  const user = { role: 'user', locationIds: ['nord'] };
  const admin = { role: 'admin', locationIds: [] };

  it('shows announcements only inside their period', () => {
    expect(announcementVisible(base, user, now)).toBe(true);
    expect(announcementVisible({ ...base, starts_at: new Date('2026-12-20T00:00:00Z') }, user, now)).toBe(false);
    expect(announcementVisible({ ...base, ends_at: new Date('2026-12-19T12:00:00Z') }, user, now)).toBe(false);
    expect(announcementVisible({ ...base, starts_at: new Date('2026-12-18T00:00:00Z'), ends_at: new Date('2026-12-20T00:00:00Z') }, user, now)).toBe(true);
  });

  it('respects audience and location', () => {
    expect(announcementVisible({ ...base, audience: 'admins' }, user, now)).toBe(false);
    expect(announcementVisible({ ...base, audience: 'admins' }, admin, now)).toBe(true);
    expect(announcementVisible({ ...base, audience: 'users' }, admin, now)).toBe(false);
    expect(announcementVisible({ ...base, location_id: 'sued' }, user, now)).toBe(false);
    expect(announcementVisible({ ...base, location_id: 'nord' }, user, now)).toBe(true);
    expect(announcementVisible({ ...base, location_id: 'sued' }, admin, now)).toBe(true);
  });
});

describe('satisfaction survey', () => {
  const config = satisfactionConfigFrom({});
  const now = Date.parse('2026-12-19T12:00:00Z');
  const closed = { created_by_user_id: 'owner', status: 'Geschlossen', closed_at: new Date('2026-12-15T12:00:00Z'), anonymized_at: null };

  it('lets only the author rate a closed ticket within the period, once', () => {
    expect(config).toEqual({ question: '', allowComment: true, daysToRespond: 14 });
    expect(canRate(closed, 'owner', config, false, now)).toBe(true);
    expect(canRate(closed, 'someone-else', config, false, now)).toBe(false);
    expect(canRate(closed, 'owner', config, true, now)).toBe(false);
    expect(canRate({ ...closed, status: 'In Bearbeitung', closed_at: null }, 'owner', config, false, now)).toBe(false);
    expect(canRate({ ...closed, anonymized_at: new Date() }, 'owner', config, false, now)).toBe(false);
    expect(canRate(closed, 'owner', { ...config, daysToRespond: 3 }, false, now)).toBe(false);
  });
});
