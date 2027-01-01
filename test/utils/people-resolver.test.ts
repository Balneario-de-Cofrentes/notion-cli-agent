import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Guest resolution tests.
 *
 * Notion's GET /v1/users (list) never returns GUEST users — only members and
 * bots — so guests can't be discovered by listing. But their ids appear in
 * pages' created_by/last_edited_by, and GET /v1/users/{id} returns a guest's
 * full info once you know the id.
 *
 * `fishGuests()` walks POST /v1/search, collects every creator/editor id that
 * isn't already a known member, GET-resolves each, and keeps type=person
 * non-members (= guests). The result is cached in ~/.config/notion/guests.json.
 *
 * Real fixture: guest Sergio Balufo, sergioangel@balneario.com.
 */

// ─── Real guest fixture ───────────────────────────────────────────────────────
const SERGIO = {
  object: 'user',
  id: '240566b6-0c2e-413a-9efa-6f011bdc3976',
  type: 'person',
  name: 'Sergio Balufo',
  person: { email: 'sergioangel@balneario.com' },
};

const MEMBER = {
  object: 'user',
  id: '11111111-1111-1111-1111-111111111111',
  type: 'person',
  name: 'Encarni',
  person: { email: 'encarni@balneario.com' },
};

const BOT = {
  object: 'user',
  id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  type: 'bot',
  name: 'Integration',
};

// ─── fs mock (controls guests.json + the homedir path) ────────────────────────
let fileStore: Record<string, string> = {};

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: vi.fn((p: string) => p in fileStore),
    readFileSync: vi.fn((p: string) => {
      if (p in fileStore) return fileStore[p];
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }),
    writeFileSync: vi.fn((p: string, data: string) => {
      fileStore[p] = data;
    }),
    mkdirSync: vi.fn(),
  };
});

let mod: typeof import('../../src/utils/people-resolver');

beforeEach(async () => {
  vi.resetModules();
  fileStore = {};
  mod = await import('../../src/utils/people-resolver');
});

describe('guests cache I/O', () => {
  it('getGuestsPath() lives next to api_key/workspace.json', () => {
    expect(mod.getGuestsPath()).toMatch(/\.config[\\/]notion[\\/]guests\.json$/);
  });

  it('readGuests() returns empty list when no cache exists', () => {
    expect(mod.readGuests()).toEqual([]);
  });

  it('writeGuests() persists {guests, updatedAt} and readGuests() round-trips', () => {
    mod.writeGuests([{ id: SERGIO.id, name: 'Sergio Balufo', email: 'sergioangel@balneario.com' }]);

    const raw = JSON.parse(fileStore[mod.getGuestsPath()]);
    expect(raw.guests).toEqual([
      { id: SERGIO.id, name: 'Sergio Balufo', email: 'sergioangel@balneario.com' },
    ]);
    expect(typeof raw.updatedAt).toBe('string');

    expect(mod.readGuests()).toEqual([
      { id: SERGIO.id, name: 'Sergio Balufo', email: 'sergioangel@balneario.com' },
    ]);
  });

  it('writeGuests() merges/dedups with an existing cache by id', () => {
    mod.writeGuests([{ id: SERGIO.id, name: 'Old name', email: 'old@balneario.com' }]);
    mod.writeGuests([
      { id: SERGIO.id, name: 'Sergio Balufo', email: 'sergioangel@balneario.com' },
      { id: 'ccc', name: 'Other Guest', email: 'other@x.com' },
    ]);

    const guests = mod.readGuests();
    expect(guests).toHaveLength(2);
    // newest write wins for the duplicate id
    expect(guests.find(g => g.id === SERGIO.id)).toEqual({
      id: SERGIO.id,
      name: 'Sergio Balufo',
      email: 'sergioangel@balneario.com',
    });
  });
});

describe('fishGuests()', () => {
  function makeClient(searchPages: any[], usersById: Record<string, any>) {
    return {
      post: vi.fn().mockResolvedValue({
        results: searchPages,
        has_more: false,
        next_cursor: null,
      }),
      get: vi.fn((path: string) => {
        const id = path.replace('users/', '');
        if (id === 'me') return Promise.resolve(BOT);
        if (usersById[id]) return Promise.resolve(usersById[id]);
        return Promise.reject(new Error(`Notion API Error (404): not found`));
      }),
    };
  }

  it('discovers the guest Sergio from a page created_by id not in the member list', async () => {
    const page = {
      object: 'page',
      id: 'page-1',
      created_by: { object: 'user', id: SERGIO.id },
      last_edited_by: { object: 'user', id: MEMBER.id },
    };
    const client = makeClient([page], { [SERGIO.id]: SERGIO, [MEMBER.id]: MEMBER });

    const guests = await mod.fishGuests(client as any, { members: [MEMBER] });

    expect(guests).toEqual([
      { id: SERGIO.id, name: 'Sergio Balufo', email: 'sergioangel@balneario.com' },
    ]);
    // must NOT re-GET the known member
    expect(client.get).toHaveBeenCalledWith(`users/${SERGIO.id}`);
    expect(client.get).not.toHaveBeenCalledWith(`users/${MEMBER.id}`);
  });

  it('persists discovered guests to the cache', async () => {
    const page = {
      object: 'page',
      id: 'page-1',
      created_by: { object: 'user', id: SERGIO.id },
      last_edited_by: { object: 'user', id: SERGIO.id },
    };
    const client = makeClient([page], { [SERGIO.id]: SERGIO });

    await mod.fishGuests(client as any, { members: [] });

    expect(mod.readGuests()).toContainEqual({
      id: SERGIO.id,
      name: 'Sergio Balufo',
      email: 'sergioangel@balneario.com',
    });
  });

  it('does not treat bots as guests', async () => {
    const page = {
      object: 'page',
      id: 'page-1',
      created_by: { object: 'user', id: BOT.id },
      last_edited_by: { object: 'user', id: BOT.id },
    };
    const client = makeClient([page], { [BOT.id]: BOT });

    const guests = await mod.fishGuests(client as any, { members: [] });
    expect(guests).toEqual([]);
  });

  it('dedups a guest id seen across many pages (one GET each)', async () => {
    const pages = Array.from({ length: 5 }, (_, i) => ({
      object: 'page',
      id: `page-${i}`,
      created_by: { object: 'user', id: SERGIO.id },
      last_edited_by: { object: 'user', id: SERGIO.id },
    }));
    const client = makeClient(pages, { [SERGIO.id]: SERGIO });

    await mod.fishGuests(client as any, { members: [] });

    const sergioGets = client.get.mock.calls.filter(
      (c: any[]) => c[0] === `users/${SERGIO.id}`,
    );
    expect(sergioGets).toHaveLength(1);
  });
});

describe('fishGuests() — incremental', () => {
  const LAST_WALK = '2026-11-10T12:00:00.000Z';
  const cached = { id: 'cached-guest', name: 'Cached', email: '' };
  const edited = (last_edited_time: string, id = SERGIO.id) => ({ created_by: { id }, last_edited_time });

  const cache = () => JSON.parse(fileStore[mod.getGuestsPath()]);

  /** Serves the given search pages in order, always claiming there are more. */
  function makeClient(...pages: unknown[][]) {
    const post = vi.fn();
    for (const results of pages) post.mockResolvedValueOnce({ results, has_more: true, next_cursor: 'next' });
    post.mockResolvedValue({ results: [], has_more: false });
    return { post, get: vi.fn().mockResolvedValue(SERGIO) };
  }

  beforeEach(() => {
    fileStore[mod.getGuestsPath()] = JSON.stringify({ guests: [cached], updatedAt: LAST_WALK, walkStartedAt: LAST_WALK });
  });

  it('stops at the first page that predates the last walk and returns every cached guest', async () => {
    const client = makeClient(
      [edited('2026-12-01T00:00:00.000Z'), edited('2026-11-01T00:00:00.000Z')],
      [edited('2026-10-01T00:00:00.000Z')],
      [edited('2026-09-01T00:00:00.000Z')],
    );
    const onProgress = vi.fn();

    const guests = await mod.fishGuests(client as any, { members: [], incremental: true, onProgress });

    expect(client.post).toHaveBeenCalledTimes(2);
    expect(client.post).toHaveBeenCalledWith('search', expect.objectContaining({
      sort: { timestamp: 'last_edited_time', direction: 'descending' },
    }));
    expect(onProgress.mock.calls).toEqual([[2], [3]]);
    expect(guests.map(g => g.id)).toEqual(['cached-guest', SERGIO.id]);
  });

  it('moves the mark to the start of the walk even when it finds nobody', async () => {
    const before = Date.now();
    await mod.fishGuests(makeClient([]) as any, { members: [], incremental: true });
    expect(Date.parse(cache().walkStartedAt)).toBeGreaterThanOrEqual(before);
  });

  it('leaves the mark alone when the walk is interrupted halfway', async () => {
    const client = makeClient([edited('2026-12-01T00:00:00.000Z')]);
    client.post.mockRejectedValueOnce(new Error('network'));
    await expect(mod.fishGuests(client as any, { members: [], incremental: true })).rejects.toThrow('network');
    expect(client.post).toHaveBeenCalledTimes(2);
    expect(cache().walkStartedAt).toBe(LAST_WALK);
  });

  it('overlaps with the last walk by ten minutes', async () => {
    const client = makeClient([edited('2026-11-10T11:51:00.000Z')], [edited('2026-11-10T11:49:00.000Z')], [edited('2026-11-10T11:48:00.000Z')]);
    await mod.fishGuests(client as any, { members: [], incremental: true });
    expect(client.post).toHaveBeenCalledTimes(2);
  });

  it('retries on the next walk a guest whose lookup failed, and forgets a 404', async () => {
    const failing = makeClient([edited('2026-12-01T00:00:00.000Z'), edited('2026-12-01T00:00:00.000Z', 'gone')]);
    failing.get.mockImplementation(async (path: string) => {
      throw new Error(`Notion API Error (${path === 'users/gone' ? 404 : 503})`);
    });
    await mod.fishGuests(failing as any, { members: [], incremental: true });
    expect(cache().pendingIds).toEqual([SERGIO.id]);

    const guests = await mod.fishGuests(makeClient([]) as any, { members: [], incremental: true });
    expect(guests.map(g => g.id)).toContain(SERGIO.id);
    expect(cache().pendingIds).toEqual([]);
  });

  it.each([
    ['a cache from before v0.25.1', { guests: [cached], updatedAt: LAST_WALK }],
    ['a cache without guests', { updatedAt: LAST_WALK, walkStartedAt: LAST_WALK }],
  ])('does a full walk with %s', async (_name, stored) => {
    fileStore[mod.getGuestsPath()] = JSON.stringify(stored);
    const client = makeClient([edited('2020-01-01T00:00:00.000Z')], [edited('2020-01-01T00:00:00.000Z')]);
    await mod.fishGuests(client as any, { members: [], incremental: true });
    expect(client.post).toHaveBeenCalledTimes(3);
  });

  it('reads everything without the option, and without a previous walk', async () => {
    const old = [edited('2020-01-01T00:00:00.000Z')];
    const full = makeClient(old, old);
    await mod.fishGuests(full as any, { members: [] });
    expect(full.post).toHaveBeenCalledTimes(3);

    fileStore = {};
    const first = makeClient(old, old);
    await mod.fishGuests(first as any, { members: [], incremental: true });
    expect(first.post).toHaveBeenCalledTimes(3);
  });
});

describe('resolvePeopleValue()', () => {
  const dir = {
    members: [MEMBER],
    guests: [{ id: SERGIO.id, name: 'Sergio Balufo', email: 'sergioangel@balneario.com' }],
  };

  it('passes a UUID through unchanged', () => {
    expect(mod.resolvePeopleValue(SERGIO.id, dir)).toBe(SERGIO.id);
  });

  it('resolves a guest by exact email', () => {
    expect(mod.resolvePeopleValue('sergioangel@balneario.com', dir)).toBe(SERGIO.id);
  });

  it('resolves a member by exact email', () => {
    expect(mod.resolvePeopleValue('encarni@balneario.com', dir)).toBe(MEMBER.id);
  });

  it('resolves a guest by case-insensitive name', () => {
    expect(mod.resolvePeopleValue('sergio balufo', dir)).toBe(SERGIO.id);
  });

  it('prefers email over name when both could match', () => {
    const tricky = {
      members: [],
      guests: [
        { id: 'g1', name: 'sergioangel@balneario.com', email: 'noise@x.com' },
        { id: 'g2', name: 'Sergio', email: 'sergioangel@balneario.com' },
      ],
    };
    expect(mod.resolvePeopleValue('sergioangel@balneario.com', tricky)).toBe('g2');
  });

  it('returns the original value unchanged when nothing matches (pass-through)', () => {
    expect(mod.resolvePeopleValue('user-123', dir)).toBe('user-123');
    expect(mod.resolvePeopleValue('unknown@nobody.com', dir)).toBe('unknown@nobody.com');
  });
});
