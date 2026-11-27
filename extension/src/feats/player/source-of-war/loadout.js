import { createLog } from '../../../core/log.js';

const log = createLog('SOURCE-OF-WAR-LOADOUT');
export const LOADOUT_STATE_NAME = 'sourceOfWar.loadout';
const TARGET_SKILLS_INDEX = 2;

function uniqHeroIds(list) {
  const out = [];
  for (let i = 0; i < (list || []).length; i++) {
    const value = list[i];
    const id = Number(value && typeof value === 'object' ? value.heroId != null ? value.heroId : value.id : value) | 0;
    if (id && out.indexOf(id) < 0) out.push(id);
  }
  return out;
}

function emptyState() {
  return { version: 1, seq: 0, preparations: {}, leases: {}, heroes: {}, component: null };
}

/** 严格编排 prepare → 902 → commit → 计数；902 失败/异常统一 rollback。 */
export async function executePreparedAttack(deps, prepareOptions) {
  const prepared = await deps.coordinator.prepare(prepareOptions);
  if (!prepared.confirmed) return { status: 'prepare-failed', prepared: prepared };
  let sent;
  try {
    sent = await deps.send();
  } catch (error) {
    const rollback = await deps.coordinator.rollback(prepared.txId);
    return { status: 'send-error', prepared: prepared, rollback: rollback, error: error };
  }
  const ret = sent && sent.ret ? sent.ret : sent;
  if (!ret || !ret.ok) {
    const rollback = await deps.coordinator.rollback(prepared.txId);
    return { status: 'rejected', prepared: prepared, rollback: rollback, ret: ret || null };
  }
  const marchId = await deps.resolveMarchId(ret, sent);
  const committed = await deps.coordinator.commit(prepared.txId, marchId);
  if (!committed.ok) return { status: 'commit-failed', prepared: prepared, committed: committed, ret: ret };
  deps.onCommitted();
  return { status: 'accepted', prepared: prepared, committed: committed, ret: ret, marchId: marchId };
}

function sameHeroes(actual, wanted) {
  if (!actual || !actual.length) return true;
  if (actual.length !== wanted.length) return false;
  return wanted.every(function (id) {
    return actual.indexOf(id) >= 0;
  });
}

/** 持久化配装租约协调器。依赖均可注入，所有公开突变经单一异步队列串行。 */
export function createLoadoutCoordinator(deps) {
  const store = deps.storage;
  const heroes = deps.heroes;
  const components = deps.components;
  const listMarches = deps.listMarches;
  const now = deps.now || Date.now;
  let state = emptyState();
  let loaded = false;
  let tail = Promise.resolve();

  function enqueue(task) {
    const current = tail.then(task, task);
    tail = current.catch(function () {});
    return current;
  }

  async function ensureLoaded() {
    if (loaded) return;
    const saved = await store.get(LOADOUT_STATE_NAME);
    if (saved && typeof saved === 'object' && saved.version === 1) state = saved;
    loaded = true;
  }

  function persist() {
    return store.set(LOADOUT_STATE_NAME, state);
  }

  function refsBusy() {
    const preps = Object.keys(state.preparations);
    for (let i = 0; i < preps.length; i++) if (state.preparations[preps[i]].releasePending) return true;
    const leases = Object.keys(state.leases);
    for (let i = 0; i < leases.length; i++) if (state.leases[leases[i]].releasePending) return true;
    return false;
  }

  async function releaseRecord(record, key, kind) {
    let failed = false;
    const ids = uniqHeroIds(record.heroIds);
    for (let i = 0; i < ids.length; i++) {
      const idKey = String(ids[i]);
      const entry = state.heroes[idKey];
      if (!entry || entry.refs.indexOf(key) < 0) continue;
      if (entry.refs.length > 1) {
        entry.refs = entry.refs.filter(function (x) { return x !== key; });
        await persist();
        continue;
      }
      const result = await heroes.switchTo(ids[i], entry.original);
      if (!result || !result.confirmed) {
        failed = true;
        continue;
      }
      delete state.heroes[idKey];
      await persist();
    }

    const epoch = state.component;
    if (epoch && epoch.refs.indexOf(key) >= 0) {
      if (epoch.refs.length > 1) {
        epoch.refs = epoch.refs.filter(function (x) { return x !== key; });
        await persist();
      } else {
        const restored = await components.switchTo(epoch.original);
        if (restored && restored.confirmed) {
          state.component = null;
          await persist();
        } else failed = true;
      }
    }

    record.releasePending = failed;
    if (!failed) {
      if (kind === 'preparation') delete state.preparations[record.txId];
      else delete state.leases[String(record.marchId)];
    }
    await persist();
    return { ok: !failed, confirmed: !failed, status: failed ? 'restore-pending' : 'released' };
  }

  async function prepareOne(options) {
    await ensureLoaded();
    if (refsBusy()) return { ok: false, confirmed: false, status: 'restore-pending' };
    const heroIds = uniqHeroIds(options.heroList);
    if (!heroIds.length) return { ok: false, confirmed: false, status: 'no-heroes' };
    const txId = 'tx-' + now() + '-' + ++state.seq;
    const ref = 'p:' + txId;
    const targetComponent = Number.isInteger(options.componentIndex) ? options.componentIndex : null;
    const record = {
      txId: txId,
      ref: ref,
      heroIds: heroIds,
      target: { x: Number(options.target && options.target.x), y: Number(options.target && options.target.y) },
      marchType: options.marchType | 0,
      requestedComponent: targetComponent,
      beforeIds: (options.beforeIds || []).map(String),
      createdAt: now(),
      releasePending: false,
    };
    state.preparations[txId] = record;
    await persist();

    for (let i = 0; i < heroIds.length; i++) {
      const id = heroIds[i];
      const idKey = String(id);
      let entry = state.heroes[idKey];
      if (!entry) {
        const original = heroes.current(id);
        if (!Number.isInteger(original) || original < 1) {
          record.releasePending = true;
          await persist();
          await releaseRecord(record, ref, 'preparation');
          return { ok: false, confirmed: false, status: 'hero-unavailable', heroId: id };
        }
        entry = state.heroes[idKey] = { original: original, refs: [] };
      }
      if (entry.refs.indexOf(ref) < 0) entry.refs.push(ref);
      await persist();
      const switched = await heroes.switchTo(id, TARGET_SKILLS_INDEX);
      if (!switched || !switched.confirmed) {
        record.releasePending = true;
        await persist();
        const rolled = await releaseRecord(record, ref, 'preparation');
        return { ok: false, confirmed: false, status: 'hero-switch-failed', heroId: id, rollback: rolled };
      }
    }

    if (targetComponent != null) {
      if (!state.component) {
        const current = await components.readCurrent();
        if (!current || !current.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          return { ok: false, confirmed: false, status: 'component-read-failed', rollback: rolled };
        }
        state.component = { original: current.index, target: targetComponent, refs: [ref] };
        await persist();
        const switched = await components.switchTo(targetComponent);
        if (!switched || !switched.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          return { ok: false, confirmed: false, status: 'component-switch-failed', rollback: rolled };
        }
      } else {
        if (state.component.refs.indexOf(ref) < 0) state.component.refs.push(ref);
        await persist();
        const kept = await components.switchTo(state.component.target);
        if (!kept || !kept.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          return { ok: false, confirmed: false, status: 'component-reuse-failed', rollback: rolled };
        }
      }
    }
    return { ok: true, confirmed: true, status: 'prepared', txId: txId, targetComponent: state.component && state.component.target };
  }

  function replaceRef(oldRef, newRef) {
    const heroKeys = Object.keys(state.heroes);
    for (let i = 0; i < heroKeys.length; i++) {
      const refs = state.heroes[heroKeys[i]].refs;
      const at = refs.indexOf(oldRef);
      if (at >= 0) refs[at] = newRef;
    }
    if (state.component) {
      const at = state.component.refs.indexOf(oldRef);
      if (at >= 0) state.component.refs[at] = newRef;
    }
  }

  async function commitOne(txId, marchId) {
    await ensureLoaded();
    const record = state.preparations[String(txId)];
    if (!record) return { ok: false, confirmed: false, status: 'missing-preparation' };
    if (marchId == null || marchId === '') {
      record.dispatched = true;
      await persist();
      return { ok: true, confirmed: false, status: 'binding-pending', txId: record.txId };
    }
    const id = String(marchId);
    if (state.leases[id]) return { ok: false, confirmed: false, status: 'duplicate-march', marchId: id };
    replaceRef(record.ref, id);
    delete state.preparations[record.txId];
    record.marchId = id;
    record.ref = id;
    record.committedAt = now();
    state.leases[id] = record;
    await persist();
    return { ok: true, confirmed: true, status: 'committed', marchId: id };
  }

  function matches(record, march) {
    if (!march || !march.id || (march.type | 0) !== (record.marchType | 0)) return false;
    if (record.beforeIds.indexOf(String(march.id)) >= 0) return false;
    if (!march.target || Number(march.target.x) !== record.target.x || Number(march.target.y) !== record.target.y) return false;
    return sameHeroes(march.heroIds, record.heroIds);
  }

  async function reconcileOne() {
    await ensureLoaded();
    const marches = await listMarches();
    if (marches === null) return { ok: false, confirmed: false, status: 'marches-unavailable' };
    const byId = {};
    for (let i = 0; i < marches.length; i++) byId[String(marches[i].id)] = marches[i];
    const prepIds = Object.keys(state.preparations);
    let bound = 0;
    let released = 0;
    let pending = 0;
    for (let i = 0; i < prepIds.length; i++) {
      const record = state.preparations[prepIds[i]];
      if (record.releasePending) {
        const done = await releaseRecord(record, record.ref, 'preparation');
        if (done.confirmed) released++; else pending++;
        continue;
      }
      const candidates = marches.filter(function (m) { return matches(record, m); });
      if (candidates.length === 1) {
        await commitOne(record.txId, candidates[0].id);
        bound++;
      } else if (candidates.length === 0 && !record.dispatched) {
        const done = await releaseRecord(record, record.ref, 'preparation');
        if (done.confirmed) released++; else pending++;
      } else pending++;
    }
    const leaseIds = Object.keys(state.leases);
    for (let i = 0; i < leaseIds.length; i++) {
      const lease = state.leases[leaseIds[i]];
      if (!byId[leaseIds[i]] || lease.releasePending) {
        const done = await releaseRecord(lease, leaseIds[i], 'lease');
        if (done.confirmed) released++; else pending++;
      }
    }
    return { ok: pending === 0, confirmed: true, status: pending ? 'pending' : 'reconciled', bound: bound, released: released, pending: pending };
  }

  return {
    prepare: function (options) { return enqueue(function () { return prepareOne(options || {}); }); },
    commit: function (txId, marchId) { return enqueue(function () { return commitOne(txId, marchId); }); },
    rollback: function (txId) {
      return enqueue(async function () {
        await ensureLoaded();
        const record = state.preparations[String(txId)];
        if (!record) return { ok: true, confirmed: true, status: 'absent' };
        record.releasePending = true;
        await persist();
        return releaseRecord(record, record.ref, 'preparation');
      });
    },
    onHomeReturn: function (marchId) {
      return enqueue(async function () {
        await ensureLoaded();
        const id = String(marchId);
        const record = state.leases[id];
        if (!record) return { ok: true, confirmed: true, status: 'untracked' };
        record.releasePending = true;
        await persist();
        return releaseRecord(record, id, 'lease');
      });
    },
    reconcile: function () { return enqueue(reconcileOne); },
    snapshot: function () { return state; },
  };
}
